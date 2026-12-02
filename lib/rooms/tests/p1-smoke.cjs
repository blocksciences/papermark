/* Black-box P1 acceptance. Local fixture tokens replace email delivery, which is out of scope. */
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const app = createRequire(path.resolve(__dirname, "../../../package.json"));
const { PrismaClient } = app("@prisma/client");
const { PDFDocument } = app("pdf-lib");
const { S3Client, PutObjectCommand, DeleteObjectCommand } =
  app("@aws-sdk/client-s3");
const { Redis } = app("@upstash/redis");
const { chromium } = require("playwright");
const base = "http://localhost:3000";
const output = process.env.P1_RESULTS_DIR || "/tmp/rooms-p1-results";
fs.mkdirSync(output, { recursive: true });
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
const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const results = [];
const fixture = { users: [], teams: [], keys: [], linkIds: [], emails: [] };
let browser;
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
async function login(context, user) {
  const token = crypto.randomBytes(32).toString("hex");
  await prisma.verificationToken.create({
    data: {
      identifier: user.email,
      token: hash(token + process.env.NEXTAUTH_SECRET),
      expires: new Date(Date.now() + 120000),
    },
  });
  const response = await context.request.get(
    base +
      "/api/auth/callback/email?" +
      new URLSearchParams({
        email: user.email,
        token,
        callbackUrl: base + "/rooms",
      }),
    { maxRedirects: 0 },
  );
  assert.equal(response.status(), 302);
  const session = await context.request.get(base + "/api/auth/session");
  assert.equal((await session.json()).user.id, user.id);
}
async function call(context, route, method = "GET", data, expected = 200) {
  const response = await context.request.fetch(base + "/api/rooms" + route, {
    method,
    ...(data !== undefined && { data }),
    timeout: 120000,
  });
  const body = await response.json();
  assert.equal(
    response.status(),
    expected,
    method + " " + route + ": " + (body.message || response.status()),
  );
  return body;
}
async function core(context, data, expected = 200) {
  const response = await context.request.post(base + "/api/views-dataroom", {
    data,
    timeout: 120000,
  });
  const body = await response.json();
  assert.equal(response.status(), expected, body.message);
  return body;
}
async function seedDocument(team, user, label) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  page.drawText(label, { x: 20, y: 100 });
  const bytes = Buffer.from(await pdf.save());
  const id = "doc_p1_" + crypto.randomUUID();
  const key = team.id + "/" + id + "/smoke.pdf";
  fixture.keys.push(key);
  await s3.send(
    new PutObjectCommand({
      Bucket: process.env.NEXT_PRIVATE_UPLOAD_BUCKET,
      Key: key,
      Body: bytes,
      ContentType: "application/pdf",
    }),
  );
  const document = await prisma.document.create({
    data: {
      id,
      name: label + ".pdf",
      teamId: team.id,
      ownerId: user.id,
      file: key,
      type: "pdf",
      storageType: "S3_PATH",
      numPages: 1,
      versions: {
        create: {
          file: key,
          type: "pdf",
          storageType: "S3_PATH",
          numPages: 1,
          versionNumber: 1,
          isPrimary: true,
        },
      },
    },
    include: { versions: true },
  });
  return { document, bytes };
}
async function main() {
  const suffix = crypto.randomUUID();
  const user = await prisma.user.create({
    data: {
      name: "P1 Local Test",
      email: "p1-" + suffix + "@example.invalid",
      emailVerified: new Date(),
      createdAt: new Date(Date.now() - 60000),
    },
  });
  fixture.users.push(user.id);
  fixture.emails.push(user.email);
  const outsider = await prisma.user.create({
    data: {
      email: "outsider-" + suffix + "@example.invalid",
      emailVerified: new Date(),
      createdAt: new Date(Date.now() - 60000),
    },
  });
  fixture.users.push(outsider.id);
  fixture.emails.push(outsider.email);
  const team = await prisma.team.create({
    data: {
      name: "P1 Local Team",
      plan: "free",
      users: { create: { userId: user.id, role: "ADMIN" } },
    },
  });
  fixture.teams.push(team.id);
  const foreign = await prisma.team.create({
    data: {
      name: "P1 Foreign Team",
      users: { create: { userId: outsider.id, role: "ADMIN" } },
    },
  });
  fixture.teams.push(foreign.id);
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  const owner = await browser.newContext();
  const stranger = await browser.newContext();
  const visitor = await browser.newContext();
  await login(owner, user);
  await login(stranger, outsider);
  const manager = await owner.newPage();
  manager.setDefaultTimeout(30000);
  let room;
  await check(
    "A1: browser login session creates P1 Test Room on a free team",
    async () => {
      await manager.goto(base + "/rooms", { timeout: 120000 });
      await manager
        .getByRole("button", { name: "Create room", exact: true })
        .waitFor({ timeout: 120000 });
      await manager
        .getByLabel("Room name", { exact: true })
        .fill("P1 Test Room");
      await manager
        .getByRole("button", { name: "Create room", exact: true })
        .click();
      await manager
        .getByRole("link", { name: "P1 Test Room", exact: true })
        .waitFor();
      room = await prisma.dataroom.findFirstOrThrow({
        where: { teamId: team.id, name: "P1 Test Room" },
      });
      await manager
        .getByRole("link", { name: "P1 Test Room", exact: true })
        .click();
      await manager
        .getByRole("heading", { name: "P1 Test Room", exact: true })
        .waitFor();
      await manager.screenshot({
        path: output + "/manager-room.png",
        fullPage: true,
      });
      return {
        roomId: room.id,
        teamPlan: "free",
        login:
          "real NextAuth callback using a local adapter-token fixture; no email delivery",
      };
    },
  );
  const root = "/" + room.id;
  const first = await seedDocument(team, user, "P0 smoke");
  const second = await seedDocument(team, user, "Root document");
  const other = await seedDocument(foreign, outsider, "Foreign document");
  let outer, nested, assigned, atRoot;
  await check(
    "A2: nested folders, assignment, rename, ordering and browser reload",
    async () => {
      outer = await call(owner, root + "/folders", "POST", {
        name: "Folder 1",
      });
      nested = await call(owner, root + "/folders", "POST", {
        name: "Nested",
        parentId: outer.id,
      });
      assigned = await call(owner, root + "/documents", "POST", {
        documentId: first.document.id,
        folderId: nested.id,
      });
      atRoot = await call(owner, root + "/documents", "POST", {
        documentId: second.document.id,
      });
      await call(owner, root, "PATCH", { name: "Temporary room name" });
      await call(owner, root, "PATCH", { name: "P1 Test Room" });
      await call(owner, root + "/folders/" + outer.id, "PATCH", {
        name: "Due diligence",
      });
      let current = await call(owner, root);
      assert.equal(
        current.folders.find((f) => f.id === nested.id).path,
        "/Due diligence/Nested",
      );
      await call(owner, root + "/order", "PUT", {
        items: [
          { id: atRoot.id, type: "document" },
          { id: outer.id, type: "folder" },
        ],
      });
      await manager.reload();
      await manager
        .getByText("P0 smoke.pdf", { exact: false })
        .first()
        .waitFor();
      current = await call(owner, root);
      assert.equal(
        current.documents.find((d) => d.id === assigned.id).folderId,
        nested.id,
      );
      assert.equal(
        current.documents.find((d) => d.id === atRoot.id).orderIndex,
        0,
      );
      assert.equal(
        current.folders.find((f) => f.id === outer.id).orderIndex,
        1,
      );
      assert.equal(current.folders.length, 2);
      await manager.screenshot({
        path: output + "/manager-contents.png",
        fullPage: true,
      });
      return {
        nestedPath: "/Due diligence/Nested",
        rootDocumentOrder: 0,
        rootFolderOrder: 1,
        persistedAfterReload: true,
      };
    },
  );
  await check(
    "Tenant isolation, scoped membership, invalid input, and CSRF rejection",
    async () => {
      await call(visitor, "?teamId=" + team.id, "GET", undefined, 401);
      await call(stranger, root, "GET", undefined, 403);
      await call(stranger, root, "PATCH", { name: "Hijack" }, 403);
      await call(
        owner,
        root + "/documents",
        "POST",
        { documentId: other.document.id },
        404,
      );
      const another = await call(owner, "", "POST", {
        name: "Other room",
        teamId: team.id,
      });
      const foreignFolder = await call(
        owner,
        "/" + another.id + "/folders",
        "POST",
        { name: "Other folder" },
      );
      await call(
        owner,
        root + "/documents/" + assigned.id,
        "PATCH",
        { folderId: foreignFolder.id },
        404,
      );
      await call(
        owner,
        root + "/folders/" + foreignFolder.id,
        "DELETE",
        undefined,
        404,
      );
      await call(owner, root + "/folders", "POST", { name: "../escape" }, 400);
      await call(owner, root, "PATCH", { isArchived: true }, 400);
      await call(
        owner,
        root + "/order",
        "PUT",
        {
          items: [
            { id: atRoot.id, type: "document" },
            { id: atRoot.id, type: "document" },
          ],
        },
        409,
      );
      const denied = await owner.request.patch(base + "/api/rooms" + root, {
        data: { name: "CSRF" },
        headers: { origin: "https://attacker.example" },
      });
      assert.equal(denied.status(), 403);
      await prisma.userTeam.create({
        data: { userId: outsider.id, teamId: team.id, role: "DATAROOM_MEMBER" },
      });
      await call(stranger, root, "GET", undefined, 403);
      await prisma.userDataroom.create({
        data: { userId: outsider.id, teamId: team.id, dataroomId: room.id },
      });
      const scoped = await call(stranger, root);
      assert.deepEqual(scoped.availableDocuments, []);
      await call(
        stranger,
        root + "/documents",
        "POST",
        { documentId: second.document.id },
        403,
      );
      await prisma.userTeam.update({
        where: { userId_teamId: { userId: outsider.id, teamId: team.id } },
        data: { blockedAt: new Date() },
      });
      await call(stranger, root, "GET", undefined, 403);
      return {
        crossTeam: "denied",
        crossRoomFolder: "denied",
        scopedRoomAccess: "enforced",
        blockedMember: "denied",
        duplicateOrdering: "rejected",
        csrf: "denied",
      };
    },
  );
  await check(
    "Folder deletion and assignment removal preserve original documents",
    async () => {
      await call(
        owner,
        root + "/folders/" + outer.id,
        "DELETE",
        undefined,
        409,
      );
      const empty = await call(owner, root + "/folders", "POST", {
        name: "Empty folder",
      });
      await call(owner, root + "/folders/" + empty.id, "DELETE");
      await call(owner, root + "/documents/" + atRoot.id, "DELETE");
      assert.ok(
        await prisma.document.findUnique({ where: { id: second.document.id } }),
      );
      atRoot = await call(owner, root + "/documents", "POST", {
        documentId: second.document.id,
      });
      await call(owner, root + "/documents/" + atRoot.id, "PATCH", {
        folderId: nested.id,
      });
      await call(owner, root + "/order", "PUT", {
        folderId: nested.id,
        items: [
          { id: atRoot.id, type: "document" },
          { id: assigned.id, type: "document" },
        ],
      });
      let tree = await call(owner, root);
      assert.equal(
        tree.documents.find((d) => d.id === atRoot.id).orderIndex,
        0,
      );
      await call(owner, root + "/documents/" + atRoot.id, "PATCH", {
        folderId: null,
      });
      await call(owner, root + "/order", "PUT", {
        items: [
          { id: atRoot.id, type: "document" },
          { id: outer.id, type: "folder" },
        ],
      });
      return {
        nonemptyFolder: "409",
        emptyFolder: "deleted",
        originalDocument: "preserved",
        documentMoveAndReorder: "passed",
      };
    },
  );
  let link;
  const visitorEmail = "visitor-" + suffix + "@example.invalid";
  fixture.emails.push(visitorEmail);
  const publicPage = await visitor.newPage();
  publicPage.setDefaultTimeout(30000);
  await check(
    "A3: verified visitor browser sees tree and opens byte-identical PDF",
    async () => {
      link = await call(owner, root + "/links", "POST", {
        expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
        emailAuthenticated: true,
      });
      fixture.linkIds.push(link.id);
      const stored = await prisma.link.findUniqueOrThrow({
        where: { id: link.id },
      });
      assert.equal(stored.linkType, "DATAROOM_LINK");
      assert.equal(stored.teamId, team.id);
      assert.equal(stored.dataroomId, room.id);
      let gate = await call(visitor, "/shared/" + link.id);
      assert.equal(gate.verificationRequired, true);
      assert.equal(gate.documents, undefined);
      const req = {
        linkId: link.id,
        dataroomId: room.id,
        linkType: "DATAROOM_LINK",
        viewType: "DATAROOM_VIEW",
        email: visitorEmail,
      };
      await core(visitor, { ...req, code: "WRONG-CODE" }, 401);
      assert.equal(await prisma.view.count({ where: { linkId: link.id } }), 0);
      await publicPage.goto(base + "/view/rooms/" + link.id, {
        timeout: 120000,
      });
      await publicPage
        .getByLabel("Email address", { exact: true })
        .fill(visitorEmail);
      await publicPage
        .getByRole("button", { name: "Send verification code", exact: true })
        .click();
      await publicPage
        .getByLabel("Verification code", { exact: true })
        .waitFor({ timeout: 120000 });
      const otp = await prisma.verificationToken.findFirstOrThrow({
        where: { identifier: "otp:" + link.id + ":" + visitorEmail },
      });
      await publicPage
        .getByLabel("Verification code", { exact: true })
        .fill(otp.token);
      await publicPage
        .getByRole("button", { name: "Verify and open room", exact: true })
        .click();
      await publicPage
        .getByRole("heading", { name: "P1 Test Room", exact: true })
        .waitFor({ timeout: 120000 });
      assert.equal(
        await prisma.verificationToken.count({
          where: { identifier: otp.identifier, token: otp.token },
        }),
        0,
      );
      await publicPage.getByText("Due diligence", { exact: true }).waitFor();
      await publicPage.getByText("Nested", { exact: true }).waitFor();
      // The core binds visitor sessions to browser headers/client hints.
      // Continue session checks in that browser rather than an API client's fingerprint.
      gate = await publicPage.evaluate(async (id) => {
        const response = await fetch("/api/rooms/shared/" + id);
        if (!response.ok) throw Error("Verified tree request failed");
        return response.json();
      }, link.id);
      assert.ok(gate.documents.some((d) => d.id === assigned.id));
      const openedResponse = publicPage.waitForResponse(
        (r) =>
          r.url().endsWith("/api/views-dataroom") &&
          r.request().method() === "POST",
      );
      await publicPage.getByRole("button", { name: /P0 smoke.pdf/ }).click();
      const response = await openedResponse;
      assert.equal(response.status(), 200);
      const opened = await response.json();
      assert.ok(opened.file);
      const pdf = await visitor.request.get(opened.file);
      assert.equal(pdf.status(), 200);
      assert.equal(hash(await pdf.body()), hash(first.bytes));
      const view = await prisma.view.findUniqueOrThrow({
        where: { id: opened.viewId },
      });
      assert.equal(view.linkId, link.id);
      assert.equal(view.dataroomId, room.id);
      assert.equal(view.documentId, first.document.id);
      assert.equal(view.viewerEmail, visitorEmail);
      assert.equal(view.verified, true);
      await publicPage
        .getByRole("heading", { name: "P0 smoke.pdf", exact: true })
        .waitFor();
      await publicPage.screenshot({
        path: output + "/visitor-document.png",
        fullPage: true,
      });
      const branding = await publicPage.evaluate(() => ({
        title: document.title,
        text: document.body.innerText,
        metadata: [...document.querySelectorAll("meta")]
          .map((node) => node.content)
          .join(" "),
        assets: [...document.querySelectorAll("img")]
          .map((node) => node.src + " " + node.alt)
          .join(" "),
      }));
      assert.ok(
        !/papermark/i.test(JSON.stringify(branding)),
        "new visitor UI contains upstream branding",
      );
      await publicPage.reload();
      await publicPage
        .getByRole("heading", { name: "P1 Test Room", exact: true })
        .waitFor();
      return {
        linkId: link.id,
        expiry: stored.expiresAt.toISOString(),
        emailVerification:
          "core-generated OTP read from local test DB; no email delivery",
        verifiedViewId: view.id,
        sha256: hash(first.bytes),
        sessionSurvivesReload: true,
      };
    },
  );
  await check(
    "A4: expiry rejects page data and core document access without another View",
    async () => {
      await call(owner, root + "/links/" + link.id, "PATCH", {
        expiresAt: new Date(Date.now() - 60000).toISOString(),
      });
      const count = await prisma.view.count({ where: { linkId: link.id } });
      const expired = await call(
        visitor,
        "/shared/" + link.id,
        "GET",
        undefined,
        404,
      );
      assert.equal(expired.message, "Link has expired.");
      const refused = await core(
        visitor,
        {
          linkId: link.id,
          dataroomId: room.id,
          linkType: "DATAROOM_LINK",
          viewType: "DOCUMENT_VIEW",
          documentVersionId: first.document.versions[0].id,
          hasPages: false,
          email: visitorEmail,
        },
        404,
      );
      assert.equal(refused.message, "Link has expired.");
      await publicPage.reload();
      await publicPage
        .getByRole("alert")
        .filter({ hasText: "Link has expired." })
        .waitFor();
      assert.equal(
        await prisma.view.count({ where: { linkId: link.id } }),
        count,
      );
      return {
        viewsBefore: count,
        viewsAfter: count,
        status: 404,
        message: expired.message,
      };
    },
  );
}
(async () => {
  try {
    await main();
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    if (browser) {
      for (const context of browser.contexts()) {
        for (const cookie of await context.cookies()) {
          if (
            cookie.name.startsWith("pm_drs_") &&
            !cookie.name.startsWith("pm_drs_flag_")
          )
            await redis.del("dataroom_session:" + cookie.value);
        }
      }
      await browser.close();
    }
    try {
      for (const teamId of fixture.teams) {
        const viewers = await prisma.viewer.findMany({
          where: { teamId },
          select: { id: true },
        });
        for (const viewer of viewers)
          await redis.del("viewer_sessions:" + viewer.id);
      }
      for (const email of fixture.emails)
        await prisma.verificationToken.deleteMany({
          where: { identifier: { contains: email } },
        });
      for (const teamId of fixture.teams)
        await prisma.team.delete({ where: { id: teamId } });
      for (const id of fixture.users)
        await prisma.user.delete({ where: { id } });
      for (const Key of fixture.keys)
        await s3.send(
          new DeleteObjectCommand({
            Bucket: process.env.NEXT_PRIVATE_UPLOAD_BUCKET,
            Key,
          }),
        );
    } catch (e) {
      console.error("Fixture cleanup failed:", e.message);
      process.exitCode = 1;
    }
    await prisma.$disconnect();
    fs.writeFileSync(
      output + "/results.json",
      JSON.stringify({ checkedAt: new Date().toISOString(), results }, null, 2),
    );
  }
})();
