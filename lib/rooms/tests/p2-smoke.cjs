/* Local access-control acceptance. Real delivery is a separate, explicit B2 run. */
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { PrismaClient } = require("@prisma/client");
const { PDFDocument } = require("pdf-lib");
const {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
} = require("@aws-sdk/client-s3");
const { Redis } = require("@upstash/redis");
const { chromium } = require("playwright");
const prisma = new PrismaClient();
const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN,
});
const s3 = new S3Client({
  endpoint: process.env.NEXT_PRIVATE_UPLOAD_ENDPOINT,
  region: process.env.NEXT_PRIVATE_UPLOAD_REGION,
  credentials: {
    accessKeyId: process.env.NEXT_PRIVATE_UPLOAD_ACCESS_KEY_ID,
    secretAccessKey: process.env.NEXT_PRIVATE_UPLOAD_SECRET_ACCESS_KEY,
  },
});
const base = "http://localhost:3000";
const output =
  process.env.P2_RESULTS_DIR ||
  process.env.P2_RESEND_RESULTS_DIR ||
  "/tmp/rooms-p2-results";
fs.mkdirSync(output, { recursive: true });
const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const results = [];
const keys = [];
const emails = [];
let browser, owner, team, link;
const realDelivery = process.env.P2_RESEND_ACCEPTANCE === "1";
let deliveryProof = null,
  runError;
async function check(name, fn) {
  try {
    const evidence = await fn();
    results.push({ name, status: "passed", evidence });
    console.log("PASS " + name);
  } catch (e) {
    results.push({ name, status: "failed", error: e.message });
    console.error("FAIL " + name + ": " + e.message);
    throw e;
  }
}
async function api(context, route, method = "GET", data, status = 200) {
  const r = await context.request.fetch(base + "/api/rooms" + route, {
    method,
    ...(data !== undefined && { data }),
    timeout: 120000,
  });
  const b = await r.json();
  assert.equal(
    r.status(),
    status,
    method + " " + route + ": " + (b.message || b.error || r.status()),
  );
  return b;
}
async function browserRequest(page, route, data, method = "POST") {
  return page.evaluate(
    async ({ route, data, method }) => {
      const r = await fetch(route, {
        method,
        headers: { "content-type": "application/json" },
        ...(data !== undefined && { body: JSON.stringify(data) }),
      });
      return { status: r.status, body: await r.json() };
    },
    { route, data, method },
  );
}
async function seedDocument(label, folderId, roomId, ownerId) {
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 200]).drawText(label, { x: 20, y: 100 });
  const bytes = Buffer.from(await pdf.save());
  const docId = "doc_p2_" + crypto.randomUUID();
  const key = team.id + "/" + docId + "/source.pdf";
  keys.push(key);
  await s3.send(
    new PutObjectCommand({
      Bucket: process.env.NEXT_PRIVATE_UPLOAD_BUCKET,
      Key: key,
      Body: bytes,
      ContentType: "application/pdf",
    }),
  );
  const doc = await prisma.document.create({
    data: {
      id: docId,
      name: label + ".pdf",
      teamId: team.id,
      ownerId,
      file: key,
      type: "pdf",
      storageType: "S3_PATH",
      versions: {
        create: {
          versionNumber: 1,
          isPrimary: true,
          file: key,
          type: "pdf",
          storageType: "S3_PATH",
          numPages: 1,
        },
      },
    },
    include: { versions: true },
  });
  const assignment = await prisma.dataroomDocument.create({
    data: { dataroomId: roomId, documentId: doc.id, folderId, orderIndex: 0 },
  });
  return { doc, assignment, bytes };
}
async function verify(page, email) {
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page
    .getByRole("button", { name: "Send verification code", exact: true })
    .click();
  await page
    .getByLabel("Verification code", { exact: true })
    .waitFor({ timeout: 120000 });
  const otp = await prisma.verificationToken.findFirstOrThrow({
    where: { identifier: "otp:" + link.id + ":" + email },
  });
  await page.getByLabel("Verification code", { exact: true }).fill(otp.token);
  await page
    .getByRole("button", { name: "Verify and open room", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "P2 Test Room", exact: true })
    .waitFor({ timeout: 120000 });
}
async function main() {
  if (realDelivery) {
    assert.notEqual(process.env.P2_TEST_MISSING_MAIL, "1");
    assert.ok(
      process.env.P2_RECIPIENT_A &&
        process.env.P2_RECIPIENT_B &&
        process.env.P2_EXPECTED_FROM,
      "Supply authorized recipients and the approved From address.",
    );
    assert.notEqual(process.env.P2_RECIPIENT_A, process.env.P2_RECIPIENT_B);
    require("tsx/cjs");
    const sender = await require("../mail.tsx").verifiedRoomSender();
    assert.equal(
      sender.from,
      "Data Room <" + process.env.P2_EXPECTED_FROM + ">",
    );
    deliveryProof = { sender, invitations: [] };
  }
  const suffix = crypto.randomUUID();
  const emailA = realDelivery
      ? process.env.P2_RECIPIENT_A
      : "p2-a-" + suffix + "@example.invalid",
    emailB = realDelivery
      ? process.env.P2_RECIPIENT_B
      : "p2-b-" + suffix + "@example.invalid";
  emails.push(emailA, emailB);
  owner = await prisma.user.create({
    data: {
      email: "p2-owner-" + suffix + "@example.invalid",
      emailVerified: new Date(),
      createdAt: new Date(Date.now() - 60000),
    },
  });
  emails.push(owner.email);
  team = await prisma.team.create({
    data: {
      name: "P2 fixture " + suffix,
      plan: "free",
      users: { create: { userId: owner.id, role: "ADMIN" } },
    },
  });
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  const admin = await browser.newContext(),
    contextA = await browser.newContext(),
    contextB = await browser.newContext();
  const token = crypto.randomBytes(32).toString("hex");
  await prisma.verificationToken.create({
    data: {
      identifier: owner.email,
      token: hash(token + process.env.NEXTAUTH_SECRET),
      expires: new Date(Date.now() + 120000),
    },
  });
  const login = await admin.request.get(
    base +
      "/api/auth/callback/email?" +
      new URLSearchParams({
        email: owner.email,
        token,
        callbackUrl: base + "/rooms",
      }),
    { maxRedirects: 0 },
  );
  assert.equal(login.status(), 302);
  const room = await api(admin, "", "POST", {
    teamId: team.id,
    name: "P2 Test Room",
  });
  const root = "/" + room.id;
  const access = root + "/access";
  const outer = await api(admin, root + "/folders", "POST", {
    name: "Folder X",
  });
  const inner = await api(admin, root + "/folders", "POST", {
    name: "Nested",
    parentId: outer.id,
  });
  const doc1 = await seedDocument("Document 1", inner.id, room.id, owner.id),
    doc2 = await seedDocument("Document 2", null, room.id, owner.id),
    doc3 = await seedDocument("Document 3", null, room.id, owner.id);
  link = await api(admin, root + "/links", "POST", {
    expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
    emailAuthenticated: true,
  });
  const manager = await admin.newPage();
  manager.setDefaultTimeout(30000);
  await manager.goto(base + "/rooms/" + room.id, { timeout: 120000 });
  let groupA, groupB, invitationB;
  await check(
    "B1: baseline fixture and group-management UI on a free team",
    async () => {
      await manager
        .getByLabel("Viewer group name", { exact: true })
        .fill("Group A");
      await manager
        .getByRole("button", { name: "Create viewer group", exact: true })
        .click();
      await manager
        .getByRole("option", { name: "Group A", exact: true })
        .first()
        .waitFor({ state: "attached" });
      await manager
        .getByLabel("Viewer group name", { exact: true })
        .fill("Group B");
      await manager
        .getByRole("button", { name: "Create viewer group", exact: true })
        .click();
      await manager
        .getByRole("option", { name: "Group B", exact: true })
        .first()
        .waitFor({ state: "attached" });
      const state = await api(admin, access);
      assert.equal(
        state.mailConfigured,
        realDelivery,
        realDelivery
          ? "Restart the dev server after applying the Resend key."
          : "Offline smoke requires a server without a Resend key; use the authorized live acceptance mode instead.",
      );
      groupA = state.groups.find((g) => g.name === "Group A");
      groupB = state.groups.find((g) => g.name === "Group B");
      assert.ok(groupA && groupB);
      return {
        baseline: "999ac201",
        roomId: room.id,
        folders: 2,
        nestedFolder: true,
        documents: 3,
        teamPlan: "free",
      };
    },
  );
  const viewerA = await prisma.viewer.upsert({
      where: { teamId_email: { teamId: team.id, email: emailA } },
      create: { teamId: team.id, email: emailA },
      update: {},
    }),
    viewerB = await prisma.viewer.upsert({
      where: { teamId_email: { teamId: team.id, email: emailB } },
      create: { teamId: team.id, email: emailB },
      update: {},
    });
  if (realDelivery)
    await check(
      "B2: two genuine Resend sends, SENT rows and provider delivery records",
      async () => {
        const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        await pause(650);
        for (const [index, email] of [emailA, emailB].entries()) {
          const group = index === 0 ? groupA : groupB;
          const response = await api(admin, access + "/invitations", "POST", {
            linkId: link.id,
            email,
            groupId: group.id,
            ...(index === 0 && {
              customMessage:
                "This is the Data Room P2 acceptance-test invitation requested by the owner.",
            }),
          });
          assert.equal(response.invitation.status, "SENT");
          assert.ok(response.messageId);
          const row = await prisma.viewerInvitation.findUniqueOrThrow({
            where: { id: response.invitation.id },
          });
          assert.equal(row.status, "SENT");
          assert.equal(row.invitedBy, owner.id);
          if (index === 1) invitationB = row;
          deliveryProof.invitations.push({
            invitationId: row.id,
            status: row.status,
            messageId: response.messageId,
            recipient: email,
            group: group.name,
            customMessage: row.customMessage,
          });
        }
        // Exercise membership changes using actual successfully invited viewers, without sending another email.
        await api(
          admin,
          access + "/groups/" + groupA.id + "/members/" + viewerA.id,
          "DELETE",
        );
        await api(admin, access + "/groups/" + groupA.id + "/members", "POST", {
          viewerId: viewerA.id,
        });
        const { Resend } = require("resend");
        const client = new Resend(process.env.RESEND_API_KEY);
        const complete = new Set(["delivered", "opened", "clicked"]);
        const deadline = Date.now() + 60000;
        do {
          for (const invitation of deliveryProof.invitations) {
            if (complete.has(invitation.delivery?.last_event)) continue;
            await pause(650);
            const response = await client.emails.get(invitation.messageId);
            if (response.error)
              throw Error(
                "Could not read delivery record: " + response.error.message,
              );
            const record = response.data;
            assert.ok(
              record.to.some(
                (email) =>
                  email.toLowerCase() === invitation.recipient.toLowerCase(),
              ),
            );
            assert.ok(record.from.includes(process.env.P2_EXPECTED_FROM));
            invitation.delivery = {
              id: record.id,
              from: record.from,
              to: record.to,
              subject: record.subject,
              created_at: record.created_at,
              last_event: record.last_event,
            };
            if (
              ["bounced", "failed", "complained", "suppressed"].includes(
                record.last_event,
              )
            )
              throw Error("Provider reported " + record.last_event);
          }
          if (
            deliveryProof.invitations.every((invite) =>
              complete.has(invite.delivery?.last_event),
            )
          )
            break;
          await pause(1500);
        } while (Date.now() < deadline);
        assert.ok(
          deliveryProof.invitations.every((invite) =>
            complete.has(invite.delivery?.last_event),
          ),
          "Provider acceptance alone does not prove delivery.",
        );
        deliveryProof.confirmed = true;
        return deliveryProof;
      },
    );
  if (process.env.P2_TEST_MISSING_MAIL === "1")
    await check(
      "B2 failure path: no key produces visible FAILED and no message ID",
      async () => {
        await manager
          .getByLabel("Invitation email", { exact: true })
          .fill(emailB);
        await manager
          .getByLabel("Invitation viewer group", { exact: true })
          .selectOption(groupB.id);
        await manager
          .getByRole("button", { name: "Send invitation", exact: true })
          .click();
        await manager
          .getByRole("alert")
          .filter({ hasText: "Resend is not configured" })
          .waitFor({ timeout: 120000 });
        invitationB = await prisma.viewerInvitation.findFirstOrThrow({
          where: { linkId: link.id, viewerId: viewerB.id },
        });
        assert.equal(invitationB.status, "FAILED");
        assert.equal(invitationB.invitedBy, owner.id);
        const body = await api(
          admin,
          access + "/invitations",
          "POST",
          {
            linkId: link.id,
            email: emailA,
            groupId: groupA.id,
            customMessage: "Local missing-key failure proof",
          },
          502,
        );
        assert.equal(body.invitation.status, "FAILED");
        assert.equal(body.messageId, null);
        assert.match(body.error, /Resend is not configured/);
        assert.equal(
          await prisma.viewerGroupMembership.count({
            where: { viewerId: { in: [viewerA.id, viewerB.id] } },
          }),
          0,
        );
        await manager.screenshot({
          path: output + "/failed-delivery.png",
          fullPage: true,
        });
        return {
          status: "FAILED",
          messageId: null,
          error: body.error,
          realDelivery:
            "not attempted; separate B2 success acceptance required",
        };
      },
    );
  if (!invitationB)
    invitationB = await prisma.viewerInvitation.create({
      data: {
        viewerId: viewerB.id,
        linkId: link.id,
        groupId: groupB.id,
        invitedBy: owner.id,
        status: "FAILED",
        customMessage: "ACL-only local fixture; not a delivered invitation",
      },
    });
  // Existing memberships are fixture data for independent ACL testing. No SENT rows or provider IDs are fabricated.
  if (!realDelivery)
    await prisma.viewerGroupMembership.createMany({
      data: [
        { viewerId: viewerA.id, groupId: groupA.id },
        { viewerId: viewerB.id, groupId: groupB.id },
      ],
    });
  await api(admin, access + "/defaults", "PATCH", {
    defaultGroupPermissionStrategy: "HIDDEN_BY_DEFAULT",
    defaultGroupRootItemAccess: "HIDDEN",
  });
  const permissionA = [
    {
      itemId: outer.id,
      itemType: "DATAROOM_FOLDER",
      canView: true,
      canDownload: false,
    },
    {
      itemId: inner.id,
      itemType: "DATAROOM_FOLDER",
      canView: true,
      canDownload: false,
    },
    {
      itemId: doc1.assignment.id,
      itemType: "DATAROOM_DOCUMENT",
      canView: true,
      canDownload: false,
    },
    {
      itemId: doc2.assignment.id,
      itemType: "DATAROOM_DOCUMENT",
      canView: true,
      canDownload: true,
    },
  ];
  await api(admin, access + "/groups/" + groupA.id + "/permissions", "PUT", {
    permissions: permissionA,
  });
  await api(admin, access + "/groups/" + groupB.id + "/permissions", "PUT", {
    permissions: [
      {
        itemId: outer.id,
        itemType: "DATAROOM_FOLDER",
        canView: true,
        canDownload: false,
      },
      {
        itemId: doc1.assignment.id,
        itemType: "DATAROOM_DOCUMENT",
        canView: true,
        canDownload: false,
      },
    ],
  });
  const pageA = await contextA.newPage(),
    pageB = await contextB.newPage();
  pageA.setDefaultTimeout(30000);
  pageB.setDefaultTimeout(30000);
  await check(
    "B3: unlisted verification is refused before OTP and View creation",
    async () => {
      await api(admin, access + "/links/" + link.id, "PATCH", {
        enableAllowList: true,
        allowList: emailA,
      });
      await pageA.goto(base + "/view/rooms/" + link.id, { timeout: 120000 });
      await verify(pageA, emailA);
      await pageB.goto(base + "/view/rooms/" + link.id, { timeout: 120000 });
      await pageB.getByLabel("Email address", { exact: true }).fill(emailB);
      await pageB
        .getByRole("button", { name: "Send verification code", exact: true })
        .click();
      await pageB
        .getByRole("alert")
        .filter({ hasText: "Access refused" })
        .waitFor();
      assert.equal(
        await prisma.verificationToken.count({
          where: { identifier: "otp:" + link.id + ":" + emailB },
        }),
        0,
      );
      assert.equal(
        await prisma.view.count({
          where: { linkId: link.id, viewerEmail: emailB },
        }),
        0,
      );
      await api(
        admin,
        access + "/links/" + link.id,
        "PATCH",
        { enableAllowList: true, allowList: "" },
        400,
      );
      await api(admin, access + "/links/" + link.id, "PATCH", {
        enableAllowList: true,
        allowList: "@" + emailB.split("@")[1],
      });
      const outsiderEmail = "outside-" + suffix + "@different.invalid";
      emails.push(outsiderEmail);
      const unlistedContext = await browser.newContext();
      const refusedDomain = await unlistedContext.request.post(
        base + "/api/views-dataroom",
        {
          data: {
            linkId: link.id,
            dataroomId: room.id,
            linkType: "DATAROOM_LINK",
            viewType: "DATAROOM_VIEW",
            email: outsiderEmail,
          },
        },
      );
      assert.equal(refusedDomain.status(), 403);
      assert.match((await refusedDomain.json()).message, /Access refused/);
      assert.equal(
        await prisma.verificationToken.count({
          where: { identifier: "otp:" + link.id + ":" + outsiderEmail },
        }),
        0,
      );
      await unlistedContext.close();
      await pageB.reload();
      await verify(pageB, emailB);
      await api(admin, access + "/links/" + link.id, "PATCH", {
        enableAllowList: false,
        allowList: "@example.invalid",
      });
      const stored = await prisma.link.findUniqueOrThrow({
        where: { id: link.id },
      });
      assert.deepEqual(stored.allowList, []);
      return {
        unlistedStatus: 403,
        otpRows: 0,
        viewRows: 0,
        enabledEmpty: "400",
        disabledClearsEntries: true,
        listedDomain: "verified entry allowed",
        unlistedDomain: "403 before OTP",
      };
    },
  );
  let opened;
  await check(
    "B4: trees differ, downloads are conditional, and direct file routes enforce ACLs",
    async () => {
      const treeA = await browserRequest(
          pageA,
          "/api/rooms/shared/" + link.id,
          undefined,
          "GET",
        ),
        treeB = await browserRequest(
          pageB,
          "/api/rooms/shared/" + link.id,
          undefined,
          "GET",
        );
      assert.equal(treeA.status, 200);
      assert.equal(treeB.status, 200);
      assert.deepEqual(
        treeA.body.documents.map((d) => d.id).sort(),
        [doc1.assignment.id, doc2.assignment.id].sort(),
      );
      assert.deepEqual(
        treeA.body.folders.map((f) => f.id).sort(),
        [outer.id, inner.id].sort(),
      );
      assert.deepEqual(treeB.body.documents, []);
      assert.deepEqual(
        treeB.body.folders.map((f) => f.id),
        [outer.id],
      );
      await pageA.reload();
      await pageB.reload();
      await pageA
        .getByRole("button", { name: "Download Document 2.pdf", exact: true })
        .waitFor();
      assert.equal(
        await pageA
          .getByRole("button", { name: "Download Document 1.pdf", exact: true })
          .count(),
        0,
      );
      assert.equal(
        await pageB.getByRole("button", { name: /Download / }).count(),
        0,
      );
      const payload = {
        linkId: link.id,
        dataroomId: room.id,
        linkType: "DATAROOM_LINK",
        viewType: "DOCUMENT_VIEW",
        email: emailA,
        hasPages: false,
      };
      let denied = await browserRequest(pageA, "/api/views-dataroom", {
        ...payload,
        documentVersionId: doc3.doc.versions[0].id,
      });
      assert.equal(denied.status, 403);
      assert.match(denied.body.message, /Document view permission required/);
      opened = await browserRequest(pageA, "/api/views-dataroom", {
        ...payload,
        documentVersionId: doc1.doc.versions[0].id,
      });
      assert.equal(opened.status, 200);
      assert.equal(
        hash(await (await contextA.request.get(opened.body.file)).body()),
        hash(doc1.bytes),
      );
      const downloadDenied = await browserRequest(
        pageA,
        "/api/links/download/dataroom-document",
        { linkId: link.id, documentId: doc1.doc.id },
      );
      assert.equal(downloadDenied.status, 403);
      assert.match(downloadDenied.body.error, /Download permission required/);
      const genericDenied = await browserRequest(pageA, "/api/links/download", {
        linkId: link.id,
        viewId: opened.body.viewId,
      });
      assert.equal(genericDenied.status, 403);
      const download = await browserRequest(
        pageA,
        "/api/links/download/dataroom-document",
        { linkId: link.id, documentId: doc2.doc.id },
      );
      assert.equal(download.status, 200);
      const maskedChild = await browserRequest(pageB, "/api/views-dataroom", {
        ...payload,
        email: emailB,
        documentVersionId: doc1.doc.versions[0].id,
      });
      assert.equal(maskedChild.status, 403);
      const browserDownload = pageA.waitForEvent("download");
      await pageA
        .getByRole("button", { name: "Download Document 2.pdf", exact: true })
        .click();
      const downloaded = await browserDownload;
      assert.equal(
        hash(fs.readFileSync(await downloaded.path())),
        hash(doc2.bytes),
      );
      assert.equal(
        hash(
          await (await contextA.request.get(download.body.downloadUrl)).body(),
        ),
        hash(doc2.bytes),
      );
      const originalPdf = await PDFDocument.create();
      originalPdf
        .addPage([300, 200])
        .drawText("Restricted original", { x: 20, y: 100 });
      const originalBytes = Buffer.from(await originalPdf.save());
      const originalKey =
        team.id + "/" + doc2.doc.id + "/restricted-original.pdf";
      keys.push(originalKey);
      await s3.send(
        new PutObjectCommand({
          Bucket: process.env.NEXT_PRIVATE_UPLOAD_BUCKET,
          Key: originalKey,
          Body: originalBytes,
          ContentType: "application/pdf",
        }),
      );
      await prisma.documentVersion.update({
        where: { id: doc2.doc.versions[0].id },
        data: { originalFile: originalKey },
      });
      const ceiling = await prisma.permissionGroup.create({
        data: { name: "Link ceiling", teamId: team.id, dataroomId: room.id },
      });
      await prisma.permissionGroupAccessControls.createMany({
        data: permissionA.map((row) => ({
          ...row,
          groupId: ceiling.id,
          canDownloadOriginal: false,
        })),
      });
      await prisma.link.update({
        where: { id: link.id },
        data: { permissionGroupId: ceiling.id },
      });
      const limited = await browserRequest(
        pageA,
        "/api/links/download/dataroom-document",
        { linkId: link.id, documentId: doc2.doc.id },
      );
      assert.equal(limited.status, 200);
      assert.equal(
        hash(
          await (await contextA.request.get(limited.body.downloadUrl)).body(),
        ),
        hash(doc2.bytes),
      );
      const doc2View = await browserRequest(pageA, "/api/views-dataroom", {
        ...payload,
        documentVersionId: doc2.doc.versions[0].id,
      });
      assert.equal(doc2View.status, 200);
      const limitedGeneric = await browserRequest(
        pageA,
        "/api/links/download",
        { linkId: link.id, viewId: doc2View.body.viewId },
      );
      assert.equal(limitedGeneric.status, 200);
      assert.equal(
        hash(
          await (
            await contextA.request.get(limitedGeneric.body.downloadUrl)
          ).body(),
        ),
        hash(doc2.bytes),
      );
      await prisma.link.update({
        where: { id: link.id },
        data: { permissionGroupId: null },
      });
      await prisma.documentVersion.update({
        where: { id: doc2.doc.versions[0].id },
        data: { originalFile: null },
      });
      const afterRevoke = permissionA.map((p) =>
        p.itemId === doc1.assignment.id ? { ...p, canView: false } : p,
      );
      await api(
        admin,
        access + "/groups/" + groupA.id + "/permissions",
        "PUT",
        { permissions: afterRevoke },
      );
      const historical = await browserRequest(pageA, "/api/views/pages", {
        viewId: opened.body.viewId,
        documentVersionId: doc1.doc.versions[0].id,
        pageNumbers: [1],
      });
      assert.equal(historical.status, 403);
      await api(
        admin,
        access + "/groups/" + groupA.id + "/permissions",
        "PUT",
        { permissions: permissionA },
      );
      const legacy = await admin.request.get(base + "/view/" + link.id, {
        maxRedirects: 0,
      });
      assert.ok([307, 308].includes(legacy.status()));
      assert.ok(legacy.headers().location.endsWith("/view/rooms/" + link.id));
      await pageA.screenshot({ path: output + "/group-a.png", fullPage: true });
      await pageB.screenshot({ path: output + "/group-b.png", fullPage: true });
      return {
        groupA: { folders: 2, documents: 2, downloadableDocuments: 1 },
        groupB: { folders: 1, documents: 0 },
        forbiddenViewStatus: denied.status,
        viewOnlyDownloadStatus: downloadDenied.status,
        genericDownloadDenialStatus: genericDenied.status,
        originalFileCeiling:
          "both legacy routes delivered primary bytes, not the restricted original",
        hiddenParentMasksExplicitChildGrant: maskedChild.status,
        browserDownload: "SHA-256 identical",
        historicalPageDeliveryStatus: historical.status,
        downloadSha256: hash(doc2.bytes),
        legacyRedirect: legacy.status(),
      };
    },
  );
  await check(
    "B5: revocation refuses a previously verified visitor and removes memberships",
    async () => {
      const oldView = await prisma.view.findFirstOrThrow({
        where: { linkId: link.id, viewerEmail: emailB, verified: true },
      });
      await api(admin, access + "/invitations/" + invitationB.id, "DELETE");
      assert.equal(
        await prisma.viewerGroupMembership.count({
          where: { viewerId: viewerB.id, group: { dataroomId: room.id } },
        }),
        0,
      );
      assert.equal(
        await prisma.viewerInvitation.count({
          where: { viewerId: viewerB.id, linkId: link.id },
        }),
        0,
      );
      const before = await prisma.view.count({
        where: { linkId: link.id, viewerEmail: emailB },
      });
      const gate = await browserRequest(
        pageB,
        "/api/rooms/shared/" + link.id,
        undefined,
        "GET",
      );
      assert.equal(gate.body.documents, undefined);
      const refused = await browserRequest(pageB, "/api/views-dataroom", {
        linkId: link.id,
        dataroomId: room.id,
        linkType: "DATAROOM_LINK",
        viewType: "DATAROOM_VIEW",
        email: emailB,
      });
      assert.equal(refused.status, 403);
      const download = await browserRequest(
        pageB,
        "/api/links/download/dataroom-document",
        { linkId: link.id, documentId: doc2.doc.id },
      );
      assert.ok([401, 403].includes(download.status));
      assert.equal(
        await prisma.view.count({
          where: { linkId: link.id, viewerEmail: emailB },
        }),
        before,
      );
      return {
        previouslyVerifiedView: oldView.id,
        mechanism:
          "delete invitations for viewer/link; remove all room-group memberships; add email to link denyList; recheck live policy in session and entry guards",
        entryStatus: refused.status,
        downloadStatus: download.status,
        newViews: 0,
      };
    },
  );
  await check(
    "Access management validates tenant scope and permission payloads",
    async () => {
      const other = await api(admin, "", "POST", {
        teamId: team.id,
        name: "Other room",
      });
      const otherFolder = await api(
        admin,
        "/" + other.id + "/folders",
        "POST",
        { name: "Foreign folder" },
      );
      await api(
        admin,
        access + "/groups/" + groupA.id + "/permissions",
        "PUT",
        {
          permissions: [
            {
              itemId: otherFolder.id,
              itemType: "DATAROOM_FOLDER",
              canView: true,
              canDownload: true,
            },
          ],
        },
        404,
      );
      await api(
        admin,
        access + "/groups/" + groupA.id + "/permissions",
        "PUT",
        {
          permissions: [
            {
              itemId: doc1.assignment.id,
              itemType: "DATAROOM_DOCUMENT",
              canView: false,
              canDownload: true,
            },
          ],
        },
        400,
      );
      return { crossRoom: 404, downloadWithoutView: 400 };
    },
  );
}
(async () => {
  try {
    await main();
  } catch (e) {
    runError = e.message;
    console.error(e.message);
    process.exitCode = 1;
    if (browser)
      for (const [i, context] of browser.contexts().entries())
        for (const [j, page] of context.pages().entries())
          await page
            .screenshot({
              path: output + "/failure-" + i + "-" + j + ".png",
              fullPage: true,
            })
            .catch(() => {});
  } finally {
    if (browser) {
      for (const context of browser.contexts())
        for (const cookie of await context.cookies())
          if (
            cookie.name.startsWith("pm_drs_") &&
            !cookie.name.startsWith("pm_drs_flag_")
          )
            await redis.del("dataroom_session:" + cookie.value);
      await browser.close();
    }
    try {
      for (const email of emails) {
        const identifiers = [];
        if (email === owner?.email) identifiers.push(email);
        if (link && team)
          identifiers.push(
            "otp:" + link.id + ":" + email,
            "link-verification:" + link.id + ":" + team.id + ":" + email,
          );
        if (identifiers.length)
          await prisma.verificationToken.deleteMany({
            where: { identifier: { in: identifiers } },
          });
      }
      if (team) {
        const viewers = await prisma.viewer.findMany({
          where: { teamId: team.id },
          select: { id: true },
        });
        for (const viewer of viewers)
          await redis.del("viewer_sessions:" + viewer.id);
        await prisma.team.delete({ where: { id: team.id } });
      }
      if (owner) await prisma.user.delete({ where: { id: owner.id } });
      for (const Key of keys)
        await s3.send(
          new DeleteObjectCommand({
            Bucket: process.env.NEXT_PRIVATE_UPLOAD_BUCKET,
            Key,
          }),
        );
    } catch (e) {
      console.error("Cleanup failed:", e.message);
      process.exitCode = 1;
    }
    await prisma.$disconnect();
    fs.writeFileSync(
      output + "/results.json",
      JSON.stringify(
        {
          checkedAt: new Date().toISOString(),
          realDeliveryRequested: realDelivery,
          realDeliveryClaimed: deliveryProof?.confirmed === true,
          ...(runError && { error: runError }),
          ...(deliveryProof && { deliveryProof }),
          results,
        },
        null,
        2,
      ),
    );
  }
})();
