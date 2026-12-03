/* Authorized real-mail P3 acceptance. Fixtures are isolated and removed; delivered records are kept as evidence. */
const assert = require("node:assert/strict"),
  crypto = require("node:crypto"),
  fs = require("node:fs"),
  path = require("node:path"),
  cp = require("node:child_process");
const { PrismaClient } = require("@prisma/client"),
  { PDFDocument } = require("pdf-lib"),
  {
    S3Client,
    PutObjectCommand,
    DeleteObjectCommand,
  } = require("@aws-sdk/client-s3"),
  { Redis } = require("@upstash/redis"),
  { chromium } = require("playwright"),
  { Resend } = require("resend");
const prisma = new PrismaClient(),
  redis = new Redis({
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
const base = "http://localhost:3000",
  out = process.env.P3_RESULTS_DIR || "/tmp/rooms-p3-results",
  serverLog =
    process.env.P3_SERVER_LOG || "/workspace/papermark-cloud/logs/p3-next.log";
fs.mkdirSync(out, { recursive: true });
const results = [],
  keys = [],
  links = [],
  sessions = [];
let browser,
  team,
  owner,
  ownerCreated = false,
  link,
  room,
  runError;
const invitationProof = [];
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (x) => crypto.createHash("sha256").update(x).digest("hex");
function visitorContext(native) {
  async function fetchInPage(url, options = {}) {
    const page =
      native
        .pages()
        .filter((p) => p.url().includes("/view/rooms/" + link.id))
        .at(-1) ?? native.pages()[0];
    const result = await page.evaluate(
      async ({ url, options }) => {
        const response = await fetch(url, {
          method: options.method ?? "GET",
          ...(options.data !== undefined && {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(options.data),
          }),
        });
        const bytes = new Uint8Array(await response.arrayBuffer());
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: btoa(Array.from(bytes, (x) => String.fromCharCode(x)).join("")),
        };
      },
      { url, options },
    );
    const body = Buffer.from(result.body, "base64");
    return {
      status: () => result.status,
      headers: () => result.headers,
      body: async () => body,
      json: async () => JSON.parse(body.toString()),
    };
  }
  return {
    newPage: () => native.newPage(),
    request: {
      fetch: fetchInPage,
      get: (url, options) => fetchInPage(url, { ...options, method: "GET" }),
      post: (url, options) => fetchInPage(url, { ...options, method: "POST" }),
    },
  };
}
async function check(name, fn) {
  try {
    const evidence = await fn();
    results.push({ name, status: "passed", evidence });
    console.log("PASS " + name);
  } catch (e) {
    results.push({ name, status: "failed", error: e.message });
    throw e;
  }
}
async function api(context, route, method = "GET", data, status = 200) {
  const response = await context.request.fetch(base + "/api/rooms" + route, {
    method,
    ...(data !== undefined && { data }),
    timeout: 120000,
  });
  const value = await response.json();
  assert.equal(
    response.status(),
    status,
    method + " " + route + ": " + JSON.stringify(value),
  );
  return value;
}
async function core(context, data, status = 200) {
  const response = await context.request.post(base + "/api/views-dataroom", {
    data: {
      linkId: link.id,
      dataroomId: room.id,
      linkType: "DATAROOM_LINK",
      ...data,
    },
    timeout: 120000,
  });
  const value = await response.json();
  assert.equal(response.status(), status, JSON.stringify(value));
  return value;
}
async function login(context) {
  const token = crypto.randomBytes(32).toString("hex");
  await prisma.verificationToken.create({
    data: {
      identifier: owner.email,
      token: hash(token + process.env.NEXTAUTH_SECRET),
      expires: new Date(Date.now() + 120000),
    },
  });
  const r = await context.request.get(
    base +
      "/api/auth/callback/email?" +
      new URLSearchParams({
        email: owner.email,
        token,
        callbackUrl: base + "/rooms",
      }),
    { maxRedirects: 0, timeout: 120000 },
  );
  assert.equal(r.status(), 302);
}
async function verify(page, email) {
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page
    .getByRole("button", { name: "Send verification code", exact: true })
    .click();
  await page
    .getByLabel("Verification code", { exact: true })
    .waitFor({ timeout: 120000 });
  const token = await prisma.verificationToken.findFirstOrThrow({
    where: { identifier: "otp:" + link.id + ":" + email },
  });
  await page.getByLabel("Verification code", { exact: true }).fill(token.token);
  await page
    .getByRole("button", { name: "Verify and open room", exact: true })
    .click();
  await page
    .getByText("Accepting as " + email + ".", { exact: true })
    .waitFor({ timeout: 120000 });
}
async function accept(page, name) {
  await page.getByLabel("Signer name", { exact: true }).fill(name);
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Accept agreement and enter", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "P3 Test Room", exact: true })
    .waitFor({ timeout: 120000 });
}
async function document(label) {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]).drawText(label, { x: 50, y: 650 });
  const bytes = Buffer.from(await pdf.save()),
    id = "doc_p3_" + crypto.randomUUID(),
    key = team.id + "/" + id + "/source.pdf";
  keys.push(key);
  await s3.send(
    new PutObjectCommand({
      Bucket: process.env.NEXT_PRIVATE_UPLOAD_BUCKET,
      Key: key,
      Body: bytes,
      ContentType: "application/pdf",
    }),
  );
  return prisma.document.create({
    data: {
      id,
      name: label + ".pdf",
      teamId: team.id,
      ownerId: owner.id,
      file: key,
      type: "pdf",
      storageType: "S3_PATH",
      numPages: 1,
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
}
function pdfEvidence(bytes, name, email) {
  const file = path.join(out, name + ".pdf");
  fs.writeFileSync(file, bytes);
  const text = cp.execFileSync("pdftotext", [file, "-"], { encoding: "utf8" });
  assert.ok(text.includes(email), text);
  assert.match(text, /20\d\d-\d\d-\d\d/);
  cp.execFileSync("pdftoppm", [
    "-png",
    "-singlefile",
    "-scale-to",
    "1200",
    file,
    path.join(out, name),
  ]);
  return { file, email, sha256: hash(bytes), text };
}
function notices() {
  return fs
    .readFileSync(serverLog, "utf8")
    .split("\n")
    .flatMap((line) => {
      const i = line.indexOf("ROOM_NOTIFICATION ");
      if (i < 0) return [];
      try {
        const x = JSON.parse(line.slice(i + 18));
        return x.linkId === link.id ? [x] : [];
      } catch {
        return [];
      }
    });
}
async function delivered(id) {
  const client = new Resend(process.env.RESEND_API_KEY),
    deadline = Date.now() + 60000;
  let record;
  do {
    await pause(700);
    const r = await client.emails.get(id);
    assert.equal(r.error, null, JSON.stringify(r.error));
    record = r.data;
    if (["delivered", "opened", "clicked"].includes(record.last_event))
      return {
        id: record.id,
        from: record.from,
        to: record.to,
        created_at: record.created_at,
        last_event: record.last_event,
      };
    if (
      ["bounced", "failed", "suppressed", "complained"].includes(
        record.last_event,
      )
    )
      throw Error(JSON.stringify(record));
    await pause(1200);
  } while (Date.now() < deadline);
  throw Error("No delivery confirmation: " + JSON.stringify(record));
}
(async () => {
  try {
    assert.equal(
      process.env.P3_REAL_MAIL,
      "1",
      "This run sends authorized invitations and owner notifications. Set P3_REAL_MAIL=1.",
    );
    const emailA = process.env.P3_RECIPIENT_A,
      emailB = process.env.P3_RECIPIENT_B;
    assert.ok(emailA && emailB && emailA !== emailB);
    require("tsx/cjs");
    const sender = await require("../mail.tsx").verifiedRoomSender();
    assert.equal(sender.from, "Data Room <invitations@ddatcorp.com>");
    owner = await prisma.user.findUnique({ where: { email: emailA } });
    if (!owner) {
      owner = await prisma.user.create({
        data: {
          email: emailA,
          emailVerified: new Date(),
          createdAt: new Date(Date.now() - 60000),
        },
      });
      ownerCreated = true;
    }
    team = await prisma.team.create({
      data: {
        name: "P3 Local Team",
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
      a = visitorContext(await browser.newContext()),
      b = visitorContext(await browser.newContext());
    await login(admin);
    room = await api(admin, "", "POST", {
      teamId: team.id,
      name: "P3 Test Room",
    });
    const doc1 = await document("View only"),
      doc2 = await document("Download allowed"),
      doc3 = await document("Hidden document");
    const assigned = [];
    for (const doc of [doc1, doc2, doc3])
      assigned.push(
        await api(admin, "/" + room.id + "/documents", "POST", {
          documentId: doc.id,
          folderId: null,
        }),
      );
    link = await api(admin, "/" + room.id + "/links", "POST", {
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      emailAuthenticated: true,
    });
    links.push(link.id);
    const groups = [];
    for (const name of ["Group A", "Group B"])
      groups.push(
        await api(admin, "/" + room.id + "/access/groups", "POST", { name }),
      );
    for (const group of groups)
      await api(
        admin,
        "/" + room.id + "/access/groups/" + group.id + "/permissions",
        "PUT",
        {
          permissions: assigned.map((x, i) => ({
            itemId: x.id,
            itemType: "DATAROOM_DOCUMENT",
            canView: i !== 2,
            canDownload: i === 1,
          })),
        },
      );
    const terms = await api(
      admin,
      "/" + room.id + "/protections/agreements",
      "POST",
      {
        name: "P3 NDA",
        content: "Keep all Data Room contents confidential.",
        contentType: "TEXT",
      },
    );
    const config = {
      text: "Confidential",
      isTiled: true,
      position: "middle-center",
      rotation: 30,
      color: "#333333",
      fontSize: 12,
      opacity: 0.55,
    };
    async function settings(notify) {
      await api(admin, "/" + room.id + "/protections/" + link.id, "PATCH", {
        enableWatermark: true,
        watermarkConfig: config,
        enableAgreement: true,
        agreementId: terms.id,
        enableNotification: notify,
      });
    }
    await settings(false);
    for (const [i, email] of [emailA, emailB].entries()) {
      const sent = await api(
        admin,
        "/" + room.id + "/access/invitations",
        "POST",
        { linkId: link.id, email, groupId: groups[i].id },
      );
      assert.equal(sent.invitation.status, "SENT");
      invitationProof.push({
        recipient: email,
        invitationId: sent.invitation.id,
        messageId: sent.messageId,
      });
    }
    const pageA = await a.newPage(),
      pageB = await b.newPage();
    await pageA.goto(base + "/view/rooms/" + link.id, { timeout: 120000 });
    await verify(pageA, emailA);
    await check(
      "C3: verified identity is gated before tree and file URLs; completed acceptance persists",
      async () => {
        const gate = await api(a, "/shared/" + link.id);
        assert.equal(gate.agreementRequired, true);
        assert.equal(gate.documents, undefined);
        assert.equal(gate.folders, undefined);
        await core(
          a,
          {
            viewType: "DOCUMENT_VIEW",
            email: emailA,
            documentVersionId: doc1.versions[0].id,
            hasConfirmedAgreement: true,
            name: "Spoofed Checkbox",
          },
          428,
        );
        const raw = await a.request.get(
          base + "/api/rooms/file/" + link.id + "/" + doc1.versions[0].id,
        );
        assert.equal(raw.status(), 428);
        await pageA.screenshot({
          path: out + "/nda-before.png",
          fullPage: true,
        });
        await accept(pageA, "Viewer A");
        const row = await prisma.agreementResponse.findFirstOrThrow({
          where: {
            agreementId: terms.id,
            linkId: link.id,
            signerEmail: emailA,
          },
        });
        assert.equal(row.signingStatus, "COMPLETED");
        assert.equal(row.signerName, "Viewer A");
        assert.ok(row.signedAt && row.viewId);
        await pageA.reload();
        await pageA
          .getByRole("heading", { name: "P3 Test Room", exact: true })
          .waitFor();
        assert.equal(
          await pageA
            .getByRole("button", {
              name: "Accept agreement and enter",
              exact: true,
            })
            .count(),
          0,
        );
        return {
          gateHasNoTree: true,
          fileBeforeAcceptance: 428,
          spoofedCheckbox: 428,
          response: {
            id: row.id,
            viewId: row.viewId,
            signerEmail: row.signerEmail,
            signerName: row.signerName,
            signingStatus: row.signingStatus,
            signedAt: row.signedAt,
          },
          reentryNoPrompt: true,
        };
      },
    );
    await pageB.goto(base + "/view/rooms/" + link.id, { timeout: 120000 });
    await verify(pageB, emailB);
    await accept(pageB, "Viewer B");
    await check(
      "C1: served view-only PDF contains the verified email and server view timestamp",
      async () => {
        const viewed = await core(a, {
          viewType: "DOCUMENT_VIEW",
          email: emailB,
          documentVersionId: doc1.versions[0].id,
          hasPages: true,
        });
        assert.ok(viewed.file.includes("/api/rooms/file/"));
        assert.equal(viewed.pages, undefined);
        assert.equal(viewed.canDownload, false);
        const response = await a.request.get(viewed.file);
        assert.equal(response.status(), 200);
        assert.match(response.headers()["cache-control"], /no-store/);
        const proof = pdfEvidence(
          await response.body(),
          "served-view-a",
          emailA,
        );
        assert.ok(!proof.text.includes(emailB));
        const oldPages = await a.request.post(base + "/api/views/pages", {
          data: {
            viewId: viewed.viewId,
            documentVersionId: doc1.versions[0].id,
            pageNumbers: [1],
          },
          timeout: 120000,
        });
        assert.equal(oldPages.status(), 403);
        return {
          ...proof,
          timestamp: response.headers()["x-room-watermark-time"],
          rawPageRefresh: 403,
          canonicalIdentityIgnoresSpoofedEmail: true,
        };
      },
    );
    await check(
      "C2: downloaded PDFs carry distinct viewer identities outside the platform",
      async () => {
        const proofs = [];
        for (const [context, email, name] of [
          [a, emailA, "download-a"],
          [b, emailB, "download-b"],
        ]) {
          const route = await context.request.post(
            base + "/api/links/download/dataroom-document",
            { data: { linkId: link.id, documentId: doc2.id }, timeout: 120000 },
          );
          assert.equal(route.status(), 200);
          const value = await route.json();
          assert.ok(value.downloadUrl.includes("/api/rooms/file/"));
          const bytes = await context.request.get(value.downloadUrl);
          assert.equal(bytes.status(), 200);
          assert.match(bytes.headers()["content-disposition"], /attachment/);
          proofs.push(pdfEvidence(await bytes.body(), name, email));
        }
        assert.ok(!proofs[0].text.includes(emailB));
        assert.ok(!proofs[1].text.includes(emailA));
        assert.notEqual(proofs[0].sha256, proofs[1].sha256);
        const refused = await a.request.post(
          base + "/api/links/download/dataroom-document",
          { data: { linkId: link.id, documentId: doc1.id } },
        );
        assert.equal(refused.status(), 403);
        return {
          pdfs: proofs,
          viewOnlyDownload: 403,
          outsideRenderer: "Poppler pdftoppm / pdftotext",
        };
      },
    );
    await check(
      "C3: a different link with a different agreement prompts again",
      async () => {
        const second = await api(admin, "/" + room.id + "/links", "POST", {
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
          emailAuthenticated: true,
        });
        links.push(second.id);
        const other = await api(
          admin,
          "/" + room.id + "/protections/agreements",
          "POST",
          {
            name: "Different NDA",
            content: "Additional confidentiality terms.",
            contentType: "TEXT",
          },
        );
        await api(admin, "/" + room.id + "/protections/" + second.id, "PATCH", {
          enableWatermark: false,
          watermarkConfig: config,
          enableAgreement: true,
          agreementId: other.id,
          enableNotification: false,
        });
        const saved = link;
        link = second;
        try {
          const page = await a.newPage();
          await page.goto(base + "/view/rooms/" + link.id, { timeout: 120000 });
          await verify(page, emailA);
          const gate = await api(a, "/shared/" + link.id);
          assert.equal(gate.agreement.id, other.id);
          assert.equal(gate.documents, undefined);
          await page.close();
        } finally {
          link = saved;
        }
        return {
          differentLink: second.id,
          differentAgreement: other.id,
          prompted: true,
        };
      },
    );
    await check(
      "C4: three owner events are delivered; link-off, NEVER, and cooldown suppress messages",
      async () => {
        await settings(true);
        await api(a, "/shared/" + link.id);
        await core(a, {
          viewType: "DOCUMENT_VIEW",
          documentVersionId: doc2.versions[0].id,
          email: emailA,
        });
        // Use a new context, so the attempt cannot be canonicalized to an already verified identity.
        const stranger = await browser.newContext();
        const blocked = await core(
          stranger,
          { viewType: "DATAROOM_VIEW", email: "blocked@example.invalid" },
          403,
        );
        await stranger.close();
        const deadline = Date.now() + 60000;
        while (notices().length < 3 && Date.now() < deadline) await pause(1000);
        const sent = notices();
        assert.equal(sent.length, 3, JSON.stringify(sent));
        assert.deepEqual(sent.map((x) => x.type).sort(), [
          "BLOCKED_ACCESS",
          "DATAROOM_VIEW",
          "DOCUMENT_VIEW",
        ]);
        for (const message of sent)
          message.delivery = await delivered(message.messageId);
        for (let i = 0; i < 4; i++) await api(a, "/shared/" + link.id);
        await pause(2500);
        assert.equal(notices().length, 3);
        await settings(false);
        await core(a, {
          viewType: "DOCUMENT_VIEW",
          email: emailA,
          documentVersionId: doc1.versions[0].id,
        });
        await pause(3000);
        assert.equal(notices().length, 3);
        for (const type of ["DATAROOM_VIEW", "DOCUMENT_VIEW", "BLOCKED_ACCESS"])
          await prisma.notificationPreference.upsert({
            where: {
              userId_teamId_type: { userId: owner.id, teamId: team.id, type },
            },
            create: {
              userId: owner.id,
              teamId: team.id,
              type,
              frequency: "NEVER",
              scope: "ALL",
            },
            update: { frequency: "NEVER" },
          });
        await settings(true);
        await core(a, {
          viewType: "DOCUMENT_VIEW",
          email: emailA,
          documentVersionId: doc1.versions[0].id,
        });
        await api(b, "/shared/" + link.id);
        await pause(3500);
        assert.equal(notices().length, 3);
        await settings(false);
        return {
          messages: sent,
          linkOffSuppressed: true,
          neverSuppressed: true,
          cooldownSuppressed: true,
          cooldownSeconds: 60,
          blockedMessage: blocked.message,
        };
      },
    );
    await check(
      "C5: archive hides the room and every link; restoration preserves ACLs",
      async () => {
        const snapshot = await api(admin, "/" + room.id + "/access"),
          before = await prisma.view.count({ where: { dataroomId: room.id } });
        const manager = await admin.newPage();
        await manager.goto(base + "/rooms/" + room.id, { timeout: 120000 });
        await manager
          .getByRole("button", { name: "Archive room", exact: true })
          .click();
        await manager
          .getByRole("button", { name: "Restore room", exact: true })
          .waitFor();
        assert.equal(
          (await api(admin, "?teamId=" + team.id)).some(
            (x) => x.id === room.id,
          ),
          false,
        );
        assert.equal(
          (await api(admin, "?teamId=" + team.id + "&archived=true")).some(
            (x) => x.id === room.id,
          ),
          true,
        );
        for (const id of links) {
          const r = await a.request.get(base + "/api/rooms/shared/" + id);
          assert.equal(r.status(), 404);
          assert.match(
            (await r.json()).message,
            /room is no longer available/i,
          );
        }
        await core(a, { viewType: "DATAROOM_VIEW", email: emailA }, 404);
        const unavailable = await a.request.get(
          base + "/api/rooms/file/" + link.id + "/" + doc2.versions[0].id,
        );
        assert.equal(unavailable.status(), 404);
        assert.equal(
          await prisma.view.count({ where: { dataroomId: room.id } }),
          before,
        );
        await pageA.reload();
        await pageA
          .getByRole("alert")
          .filter({ hasText: "This room is no longer available" })
          .waitFor();
        await pageA.screenshot({ path: out + "/archived.png", fullPage: true });
        await manager
          .getByRole("button", { name: "Restore room", exact: true })
          .click();
        await manager
          .getByRole("button", { name: "Archive room", exact: true })
          .waitFor();
        const after = await api(admin, "/" + room.id + "/access");
        assert.deepEqual(after, snapshot);
        await pageA.reload();
        await pageA
          .getByRole("heading", { name: "P3 Test Room", exact: true })
          .or(pageA.getByLabel("Email address", { exact: true }))
          .waitFor({ timeout: 120000 });
        if (await pageA.getByLabel("Email address", { exact: true }).count()) {
          await pageA.getByLabel("Email address", { exact: true }).fill(emailA);
          await pageA
            .getByRole("button", {
              name: "Send verification code",
              exact: true,
            })
            .click();
          await pageA
            .getByLabel("Verification code", { exact: true })
            .waitFor();
          const token = await prisma.verificationToken.findFirstOrThrow({
            where: { identifier: "otp:" + link.id + ":" + emailA },
          });
          await pageA
            .getByLabel("Verification code", { exact: true })
            .fill(token.token);
          await pageA
            .getByRole("button", { name: "Verify and open room", exact: true })
            .click();
        }
        await pageA
          .getByRole("heading", { name: "P3 Test Room", exact: true })
          .waitFor();
        const tree = await api(a, "/shared/" + link.id);
        assert.equal(tree.documents.length, 2);
        await core(
          a,
          {
            viewType: "DOCUMENT_VIEW",
            documentVersionId: doc3.versions[0].id,
            email: emailA,
          },
          403,
        );
        return {
          allLinkIds: links,
          archivedStatus: 404,
          viewsBefore: before,
          viewsAfterRefusal: before,
          accessStateIdentical: true,
          restoredVisibleDocuments: 2,
          restoredHiddenDocument: 403,
        };
      },
    );
    await check(
      "C3/P2: completed agreement does not bypass invitation revocation",
      async () => {
        const accepted = await prisma.agreementResponse.count({
          where: {
            linkId: link.id,
            signerEmail: emailB,
            signingStatus: "COMPLETED",
          },
        });
        assert.equal(accepted, 1);
        await api(
          admin,
          "/" +
            room.id +
            "/access/invitations/" +
            invitationProof[1].invitationId,
          "DELETE",
        );
        await core(b, { viewType: "DATAROOM_VIEW", email: emailB }, 403);
        const refused = await b.request.get(
          base + "/api/rooms/file/" + link.id + "/" + doc2.versions[0].id,
        );
        assert.equal(refused.status(), 401);
        return {
          completedResponseRetained: true,
          entryAfterRevocation: 403,
          fileAfterRevocation: 401,
        };
      },
    );
    for (const invite of invitationProof)
      invite.delivery = await delivered(invite.messageId);
  } catch (e) {
    runError = e.stack;
    console.error(e.stack);
    process.exitCode = 1;
  } finally {
    try {
      if (browser) {
        for (const context of browser.contexts()) {
          const cookies = await context.cookies();
          for (const cookie of cookies)
            if (
              cookie.name.startsWith("pm_drs_") &&
              !cookie.name.startsWith("pm_drs_flag_")
            )
              sessions.push(cookie.value);
        }
        await browser.close();
      }
      for (const token of sessions)
        await redis.del("dataroom_session:" + token);
      if (team) {
        const viewers = await prisma.viewer.findMany({
          where: { teamId: team.id },
          select: { id: true, email: true },
        });
        for (const viewer of viewers) {
          await redis.del("viewer_sessions:" + viewer.id);
          for (const id of links)
            await prisma.verificationToken.deleteMany({
              where: {
                identifier: {
                  in: [
                    `otp:${id}:${viewer.email}`,
                    `link-verification:${id}:${team.id}:${viewer.email}`,
                  ],
                },
              },
            });
        }
        await prisma.team.delete({ where: { id: team.id } });
      }
      if (ownerCreated && owner)
        await prisma.user.delete({ where: { id: owner.id } });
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
      out + "/results.json",
      JSON.stringify(
        {
          checkedAt: new Date().toISOString(),
          realMail: true,
          invitationProof,
          results,
          ...(runError && { error: runError }),
        },
        null,
        2,
      ),
    );
  }
})();
