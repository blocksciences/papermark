/* P5 fork-side acceptance with an explicit DDAT stand-in receiver. Real notifications require explicit authorized inboxes; all application fixtures are removed. */
const assert = require("node:assert/strict"),
  crypto = require("node:crypto"),
  fs = require("node:fs"),
  path = require("node:path");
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
  out = process.env.P5_RESULTS_DIR || "/tmp/rooms-p4-results",
  serverLog =
    process.env.P5_SERVER_LOG || "/workspace/papermark-cloud/logs/p4-next.log";
fs.mkdirSync(out, { recursive: true });
const results = [],
  keys = [],
  createdUsers = [],
  tokens = [],
  linkIds = [];
let browser, team, room, link, runError;
const emailA = process.env.P5_RECIPIENT_A,
  emailB = process.env.P5_RECIPIENT_B;
const pause = (ms) => new Promise((r) => setTimeout(r, ms)),
  hash = (x) => crypto.createHash("sha256").update(x).digest("hex"),
  json = (x) =>
    JSON.parse(
      JSON.stringify(x, (_, v) => (typeof v === "bigint" ? Number(v) : v)),
    );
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
function visitorContext(native) {
  async function fetchInPage(url, options = {}) {
    const page = native.pages().at(-1);
    const value = await page.evaluate(
      async ({ url, options }) => {
        const r = await fetch(url, {
          method: options.method ?? "GET",
          ...(options.data !== undefined && {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(options.data),
          }),
        });
        const bytes = new Uint8Array(await r.arrayBuffer());
        return {
          status: r.status,
          headers: Object.fromEntries(r.headers),
          body: btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")),
        };
      },
      { url, options },
    );
    const body = Buffer.from(value.body, "base64");
    return {
      status: () => value.status,
      headers: () => value.headers,
      body: async () => body,
      json: async () => JSON.parse(body.toString()),
    };
  }
  return {
    native,
    newPage: () => native.newPage(),
    request: {
      fetch: fetchInPage,
      get: (u, o) => fetchInPage(u, { ...o, method: "GET" }),
      post: (u, o) => fetchInPage(u, { ...o, method: "POST" }),
    },
  };
}
async function api(context, route, method = "GET", data, status = 200) {
  const r = await context.request.fetch(base + "/api/rooms" + route, {
    method,
    ...(data !== undefined && { data }),
    timeout: 120000,
  });
  const body = await r.json();
  assert.equal(
    r.status(),
    status,
    method + " " + route + ": " + JSON.stringify(body),
  );
  return body;
}
async function core(context, data, status = 200) {
  const r = await context.request.post(base + "/api/views-dataroom", {
    data: {
      linkId: link.id,
      dataroomId: room.id,
      linkType: "DATAROOM_LINK",
      ...data,
    },
    timeout: 120000,
  });
  const body = await r.json();
  assert.equal(r.status(), status, JSON.stringify(body));
  return body;
}
async function user(email, name) {
  let value = await prisma.user.findUnique({ where: { email } });
  if (!value) {
    value = await prisma.user.create({
      data: {
        email,
        name,
        emailVerified: new Date(),
        createdAt: new Date(Date.now() - 60000),
      },
    });
    createdUsers.push(value.id);
  }
  return value;
}
async function login(context, who) {
  const token = crypto.randomBytes(32).toString("hex");
  await prisma.verificationToken.create({
    data: {
      identifier: who.email,
      token: hash(token + process.env.NEXTAUTH_SECRET),
      expires: new Date(Date.now() + 120000),
    },
  });
  const r = await context.request.get(
    base +
      "/api/auth/callback/email?" +
      new URLSearchParams({
        email: who.email,
        token,
        callbackUrl: base + "/rooms",
      }),
    { maxRedirects: 0, timeout: 120000 },
  );
  assert.equal(r.status(), 302);
}
async function verify(context, email, linkId = link.id) {
  const page = await context.newPage();
  await page.goto(base + "/view/rooms/" + linkId, { timeout: 120000 });
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page
    .getByRole("button", { name: "Send verification code", exact: true })
    .click();
  await page
    .getByLabel("Verification code", { exact: true })
    .waitFor({ timeout: 120000 });
  const token = await prisma.verificationToken.findFirstOrThrow({
    where: { identifier: "otp:" + linkId + ":" + email },
  });
  await page.getByLabel("Verification code", { exact: true }).fill(token.token);
  await page
    .getByRole("button", { name: "Verify and open room", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "P5 Test Room", exact: true })
    .waitFor({ timeout: 120000 });
  return page;
}
async function document(owner, label) {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]).drawText(label, { x: 50, y: 650 });
  const id = "doc_p5_" + crypto.randomUUID(),
    key = team.id + "/" + id + "/source.pdf";
  keys.push(key);
  await s3.send(
    new PutObjectCommand({
      Bucket: process.env.NEXT_PRIVATE_UPLOAD_BUCKET,
      Key: key,
      Body: Buffer.from(await pdf.save()),
      ContentType: "application/pdf",
    }),
  );
  return prisma.document.create({
    data: {
      id,
      name: label + ".pdf",
      ownerId: owner.id,
      teamId: team.id,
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
}
async function waitFor(fn, label, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await pause(500);
  }
  throw Error("Timed out: " + label);
}
async function delivered(messageId) {
  const client = new Resend(process.env.RESEND_API_KEY);
  return waitFor(async () => {
    await pause(700);
    const r = await client.emails.get(messageId);
    assert.equal(r.error, null, JSON.stringify(r.error));
    if (
      ["bounced", "failed", "suppressed", "complained"].includes(
        r.data.last_event,
      )
    )
      throw Error(JSON.stringify(r.data));
    return ["delivered", "opened", "clicked"].includes(r.data.last_event)
      ? {
          id: r.data.id,
          from: r.data.from,
          to: r.data.to,
          created_at: r.data.created_at,
          last_event: r.data.last_event,
        }
      : null;
  }, "provider delivery " + messageId);
}
async function sourceVisitors() {
  return json(
    await prisma.$queryRaw`
 SELECT v."viewerId", MAX(v."viewerEmail") AS email, MAX(v."viewerName") AS name, BOOL_OR(v.verified) AS "hasVerifiedVisit", MIN(v."viewedAt") AS "firstSeen", MAX(GREATEST(v."viewedAt", COALESCE(v."downloadedAt",v."viewedAt"))) AS "lastSeen",
 COUNT(*) FILTER (WHERE v."viewType"='DATAROOM_VIEW') AS "roomEntries",
 COUNT(*) FILTER (WHERE v."viewType"='DOCUMENT_VIEW' AND v."downloadType" IS NULL) AS "documentViews",
 COUNT(DISTINCT v."documentId") FILTER (WHERE v."viewType"='DOCUMENT_VIEW' AND v."downloadType" IS NULL) AS "distinctDocuments",
 COUNT(*) FILTER (WHERE v."downloadedAt" IS NOT NULL) AS "downloads"
 FROM "View" v JOIN "Link" l ON l.id=v."linkId"
 WHERE v."dataroomId"=${room.id} AND l."dataroomId"=${room.id} AND l."teamId"=${team.id} AND l."linkType"='DATAROOM_LINK' AND NOT v."isArchived" AND (v."teamId"=${team.id} OR v."teamId" IS NULL)
 GROUP BY v."viewerId" ORDER BY v."viewerId"`,
  );
}
async function sourceDocuments() {
  return json(
    await prisma.$queryRaw`
 SELECT v."documentId", COUNT(*) FILTER (WHERE v."viewType"='DOCUMENT_VIEW' AND v."downloadType" IS NULL) AS views,
 COUNT(DISTINCT v."viewerId") FILTER (WHERE v."viewType"='DOCUMENT_VIEW' AND v."downloadType" IS NULL) AS "uniqueViewers",
 COUNT(*) FILTER (WHERE v."downloadedAt" IS NOT NULL) AS downloads,
 MAX(v."viewedAt") FILTER (WHERE v."viewType"='DOCUMENT_VIEW' AND v."downloadType" IS NULL) AS "lastViewed"
 FROM "View" v JOIN "Link" l ON l.id=v."linkId"
 WHERE v."dataroomId"=${room.id} AND v."documentId" IS NOT NULL AND l."dataroomId"=${room.id} AND l."teamId"=${team.id} AND l."linkType"='DATAROOM_LINK' AND NOT v."isArchived" AND (v."teamId"=${team.id} OR v."teamId" IS NULL)
 GROUP BY v."documentId" ORDER BY v."documentId"`,
  );
}
require("tsx/cjs");
const {
  provisionPartition,
  issueCredential,
} = require("../integration/state.ts");
const { runIntegrationWorker } = require("../integration/worker.ts");
const { postWebhook } = require("../integration/security.ts");
const http = require("node:http");
const teams = [],
  secrets = new Map(),
  received = [],
  receiverErrors = [];
let receiver,
  owner,
  credentialA,
  bindings = [],
  questionText = "Private P5 question: do not publish this text";
async function service(credential, route, method = "GET", data, status = 200) {
  const r = await fetch(base + "/api/rooms/integration/v1" + route, {
    method,
    headers: {
      Authorization: "Bearer " + credential,
      ...(data !== undefined && { "Content-Type": "application/json" }),
    },
    ...(data !== undefined && { body: JSON.stringify(data) }),
    signal: AbortSignal.timeout(120000),
  });
  const value = await r.json();
  assert.equal(
    r.status,
    status,
    method + " " + route + ": " + JSON.stringify(value),
  );
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  return value;
}
async function initializeReceiver() {
  let forceFailure = true;
  receiver = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString(),
        payload = JSON.parse(raw);
      const timestamp = req.headers["data-room-timestamp"],
        signature = req.headers["data-room-signature"],
        secret = secrets.get(payload.partition);
      assert.ok(secret);
      assert.match(signature, /^v1=[0-9a-f]{64}$/);
      assert.ok(Math.abs(Date.now() / 1000 - Number(timestamp)) < 300);
      const expected = crypto
        .createHmac("sha256", secret)
        .update(timestamp + "." + raw)
        .digest();
      assert.ok(
        crypto.timingSafeEqual(
          Buffer.from(signature.slice(3), "hex"),
          expected,
        ),
      );
      assert.equal(req.headers["data-room-event-id"], payload.id);
      assert.equal(payload.id, payload.idempotencyKey);
      assert.ok(
        [
          "room.first_visit",
          "agreement.completed",
          "document.downloaded",
          "question.asked",
        ].includes(payload.type),
      );
      assert.ok(!raw.includes(questionText));
      assert.ok(
        !/"(content|answer|password|secret|credential|file|documentName)"/.test(
          raw,
        ),
      );
      const status = forceFailure ? 500 : 204;
      forceFailure = false;
      received.push({
        payload,
        raw,
        signatureValid: true,
        status,
        timestamp,
        keyVersion: req.headers["data-room-key-id"],
        receivedAt: new Date().toISOString(),
      });
      res.writeHead(status);
      res.end();
    } catch (e) {
      receiverErrors.push(e.message);
      res.writeHead(400);
      res.end();
    }
  });
  await new Promise((r) => receiver.listen(0, "127.0.0.1", r));
  return "http://127.0.0.1:" + receiver.address().port + "/ddat-stand-in";
}
(async () => {
  try {
    assert.equal(
      process.env.P5_REAL_MAIL,
      "1",
      "Explicit real-mail authorization flag required",
    );
    assert.ok(emailA && emailB && emailA !== emailB);
    assert.equal(
      await prisma.roomIntegrationPartition.count(),
      0,
      "Use an isolated database when real integration partitions already exist; never replace them",
    );
    const endpoint = await initializeReceiver();
    owner = await user(emailA, "P5 owner");
    const credentials = [];
    for (const partition of ["volantyx", "neura", "mintworks"]) {
      const t = await prisma.team.create({
        data: {
          name: partition + " DDAT stand-in fixture",
          users: { create: { userId: owner.id, role: "ADMIN" } },
        },
      });
      teams.push(t);
      const config = await provisionPartition(partition, t.id, endpoint, true);
      secrets.set(partition, config.webhookSecret);
      const c = await issueCredential(partition, "P5 acceptance");
      credentials.push(c);
      const stored = await prisma.roomIntegrationCredential.findUniqueOrThrow({
        where: { id: c.id },
      });
      assert.equal(stored.secretHash.length, 32);
      assert.ok(!Buffer.from(stored.secretHash).includes(c.credential));
      const storedPartition =
        await prisma.roomIntegrationPartition.findUniqueOrThrow({
          where: { id: partition },
        });
      assert.ok(
        !storedPartition.webhookSecretCiphertext.includes(config.webhookSecret),
      );
    }
    team = teams[0];
    credentialA = credentials[0].credential;
    browser = await chromium.launch({
      executablePath: "/usr/bin/chromium",
      headless: true,
      args: ["--no-sandbox"],
    });
    const admin = await browser.newContext();
    await login(admin, owner);
    let issued;
    await check(
      "E1: concurrent issuance is idempotent and additional rooms require explicit opt-in",
      async () => {
        const input = {
          externalReference: "ddat-workspace-42",
          issuanceId: "p5-issuance-1",
          name: "P5 Test Room",
        };
        const responses = await Promise.all(
          [0, 1, 2].map(async () => {
            const r = await fetch(base + "/api/rooms/integration/v1/rooms", {
              method: "POST",
              headers: {
                Authorization: "Bearer " + credentialA,
                "Content-Type": "application/json",
              },
              body: JSON.stringify(input),
              signal: AbortSignal.timeout(120000),
            });
            assert.ok([200, 201].includes(r.status), await r.clone().text());
            return { status: r.status, body: await r.json() };
          }),
        );
        assert.equal(responses.filter((r) => r.status === 201).length, 1);
        assert.equal(new Set(responses.map((r) => r.body.room.id)).size, 1);
        issued = responses[0].body;
        room = { id: issued.room.id };
        link = { id: issued.link.id };
        linkIds.push(link.id);
        assert.equal(
          await prisma.dataroom.count({ where: { teamId: team.id } }),
          1,
        );
        await service(
          credentialA,
          "/rooms",
          "POST",
          { ...input, name: "Changed" },
          409,
        );
        await service(
          credentialA,
          "/rooms",
          "POST",
          { ...input, issuanceId: "p5-issuance-2" },
          409,
        );
        const extra = await service(
          credentialA,
          "/rooms",
          "POST",
          { ...input, issuanceId: "p5-issuance-2", createAdditionalRoom: true },
          201,
        );
        linkIds.push(extra.link.id);
        const extraReplay = await service(credentialA, "/rooms", "POST", {
          ...input,
          issuanceId: "p5-issuance-2",
          createAdditionalRoom: true,
        });
        assert.equal(extra.room.id, extraReplay.room.id);
        for (let i = 1; i < 3; i++) {
          const r = await service(
            credentials[i].credential,
            "/rooms",
            "POST",
            { ...input, name: "Other partition fixture" },
            201,
          );
          bindings.push(r);
          linkIds.push(r.link.id);
        }
        return {
          responses,
          roomCountAfterRepeat: 1,
          roomCountAfterExplicitAdditional: 2,
          additionalRoom: extra,
          additionalReplay: extraReplay,
          changedInput: 409,
          unrequestedAdditional: 409,
        };
      },
    );
    const storedBinding = await prisma.roomIntegrationBinding.findUniqueOrThrow(
        { where: { roomId: room.id } },
      ),
      uiRoom = await api(admin, "", "POST", {
        teamId: team.id,
        name: "UI-only fixture",
      });
    await check(
      "E2: all three partitions, same-Team UI rooms, credentials and cursors stay isolated",
      async () => {
        const nonexistent = await service(
          credentialA,
          "/rooms/does-not-exist",
          "GET",
          undefined,
          404,
        );
        const foreign = await service(
          credentialA,
          "/rooms/" + bindings[0].room.id,
          "GET",
          undefined,
          404,
        );
        assert.deepEqual(foreign, nonexistent);
        const ui = await service(
          credentialA,
          "/rooms/" + uiRoom.id,
          "GET",
          undefined,
          404,
        );
        assert.deepEqual(ui, nonexistent);
        await service(
          credentialA,
          "/rooms/" + bindings[0].room.id + "/invitations",
          "POST",
          { recipients: [] },
          404,
        );
        await service(
          credentialA,
          "/rooms",
          "POST",
          { externalReference: "x", issuanceId: "x", teamId: teams[1].id },
          400,
        );
        const list = await service(credentialA, "/rooms");
        assert.equal(list.rooms.length, 2);
        for (const b of bindings)
          assert.ok(!JSON.stringify(list).includes(b.room.id));
        assert.ok(!JSON.stringify(list).includes(uiRoom.id));
        const page = await service(credentialA, "/rooms?limit=1");
        assert.ok(page.nextCursor);
        const second = await service(
          credentialA,
          "/rooms?limit=1&cursor=" + encodeURIComponent(page.nextCursor),
        );
        assert.equal(second.rooms.length, 1);
        assert.notEqual(page.rooms[0].room.id, second.rooms[0].room.id);
        await service(
          credentials[1].credential,
          "/rooms?cursor=" + encodeURIComponent(page.nextCursor),
          "GET",
          undefined,
          400,
        );
        const invalid = await service(
          "invalid",
          "/rooms",
          "GET",
          undefined,
          401,
        );
        const rotated = await issueCredential("volantyx", "Rotation proof");
        await prisma.roomIntegrationCredential.update({
          where: { id: credentials[0].id },
          data: { revokedAt: new Date() },
        });
        assert.deepEqual(
          await service(credentialA, "/rooms", "GET", undefined, 401),
          invalid,
        );
        credentialA = rotated.credential;
        await prisma.roomIntegrationPartition.update({
          where: { id: "volantyx" },
          data: { enabled: false },
        });
        assert.deepEqual(
          await service(credentialA, "/rooms", "GET", undefined, 401),
          invalid,
        );
        await prisma.roomIntegrationPartition.update({
          where: { id: "volantyx" },
          data: { enabled: true },
        });
        const session = await fetch(base + "/api/auth/session", {
          headers: { Authorization: "Bearer " + credentialA },
        });
        assert.deepEqual(await session.json(), {});
        const outside = await fetch(base + "/api/rooms/" + room.id, {
          headers: { Authorization: "Bearer " + credentialA },
        });
        assert.equal(outside.status, 401);
        return {
          foreign,
          nonexistent,
          sameTeamUi: ui,
          list,
          page,
          second,
          foreignCursor: 400,
          partitionOverride: 400,
          revoked: 401,
          disabled: 401,
          userSession: {},
          uiApi: 401,
        };
      },
    );
    const docs = [];
    for (const label of [
      "Review policy",
      "Financial overview",
      "Hidden exhibit",
    ])
      docs.push(await document(owner, label));
    const assignments = [];
    for (const doc of docs)
      assignments.push(
        await api(admin, "/" + room.id + "/documents", "POST", {
          documentId: doc.id,
          folderId: null,
        }),
      );
    const groupA = { id: storedBinding.defaultGroupId },
      groupB = await api(admin, "/" + room.id + "/access/groups", "POST", {
        name: "P5 second investor",
      });
    for (const [i, g] of [groupA, groupB].entries())
      await api(
        admin,
        "/" + room.id + "/access/groups/" + g.id + "/permissions",
        "PUT",
        {
          permissions: assignments.map((a, j) => ({
            itemId: a.id,
            itemType: "DATAROOM_DOCUMENT",
            canView: j === 0 || (i === 0 && j === 1),
            canDownload: i === 0 && j === 1,
          })),
        },
      );
    const a = visitorContext(await browser.newContext()),
      b = visitorContext(await browser.newContext());
    let pageA, pageB;
    await check(
      "E3: genuine invitations, partial failure, no duplicate retries and live P2 document scope",
      async () => {
        const request = {
          recipients: [
            { email: emailA, groupId: groupA.id },
            { email: "bad-address" },
            { email: emailB, groupId: groupB.id },
          ],
        };
        const sent = await service(
          credentialA,
          "/rooms/" + room.id + "/invitations",
          "POST",
          request,
        );
        assert.deepEqual(
          sent.results.map((r) => r.status),
          ["sent", "failed", "sent"],
        );
        const deliveries = [];
        for (const item of sent.results.filter((r) => r.status === "sent"))
          deliveries.push({
            email: item.email,
            messageId: item.messageId,
            provider: await delivered(item.messageId),
          });
        // Simulate a crash after a real provider acceptance but before the local acknowledgement committed.
        const originalA = sent.results.find((r) => r.email === emailA);
        await prisma.$transaction(async (tx) => {
          await tx.roomIntegrationInvite.update({
            where: {
              bindingId_normalizedEmail: {
                bindingId: storedBinding.id,
                normalizedEmail: emailA,
              },
            },
            data: { state: "AMBIGUOUS", providerMessageId: null },
          });
          const original = await tx.viewerInvitation.update({
            where: { id: originalA.invitationId },
            data: { status: "FAILED" },
          });
          await tx.viewerGroupMembership.deleteMany({
            where: { viewerId: original.viewerId, groupId: groupA.id },
          });
        });
        const recovered = await service(
          credentialA,
          "/rooms/" + room.id + "/invitations",
          "POST",
          { recipients: [{ email: emailA, groupId: groupA.id }] },
        );
        assert.equal(recovered.results[0].status, "sent");
        assert.equal(
          recovered.results[0].messageId,
          originalA.messageId,
          "Same provider key/body must recover the original message, not send a new one",
        );
        const retry = await service(
          credentialA,
          "/rooms/" + room.id + "/invitations",
          "POST",
          request,
        );
        assert.deepEqual(
          retry.results.map((r) => r.status),
          ["already_invited", "failed", "already_invited"],
        );
        await Promise.all(
          [0, 1].map(() =>
            service(credentialA, "/rooms/" + room.id + "/invitations", "POST", {
              recipients: [{ email: emailA, groupId: groupA.id }],
            }),
          ),
        );
        assert.equal(
          await prisma.viewerInvitation.count({ where: { linkId: link.id } }),
          2,
        );
        const ledger = await prisma.roomIntegrationInvite.findMany({
          where: { bindingId: storedBinding.id },
        });
        assert.ok(
          ledger.every(
            (r) =>
              r.state === "SENT" &&
              r.attemptCount === (r.normalizedEmail === emailA ? 2 : 1) &&
              r.providerMessageId,
          ),
        );
        pageA = await verify(a, emailA);
        pageB = await verify(b, emailB);
        const treeA = await api(a, "/shared/" + link.id),
          treeB = await api(b, "/shared/" + link.id);
        assert.deepEqual(
          treeA.documents.map((d) => d.id).sort(),
          assignments
            .slice(0, 2)
            .map((d) => d.id)
            .sort(),
        );
        assert.deepEqual(
          treeB.documents.map((d) => d.id),
          [assignments[0].id],
        );
        await core(
          b,
          {
            viewType: "DOCUMENT_VIEW",
            documentVersionId: docs[1].versions[0].id,
            email: emailB,
            hasPages: false,
          },
          403,
        );
        await runIntegrationWorker({ allowLocalTestEndpoint: true });
        assert.ok(received.some((r) => r.status === 500));
        return {
          sent,
          retry,
          deliveries,
          lostAcknowledgement: {
            simulatedFixtureState: true,
            originalProviderId: originalA.messageId,
            recovered,
          },
          invitationCount: 2,
          ledgerAttempts: ledger.map((r) => ({
            id: r.id,
            attemptCount: r.attemptCount,
            providerMessageId: r.providerMessageId,
          })),
          visibleA: treeA.documents.map((d) => d.document.name),
          visibleB: treeB.documents.map((d) => d.document.name),
          deniedDocument: 403,
        };
      },
    );
    await check(
      "E4: read-back is exactly P4 analytics and raw Views, including NDA and all download paths",
      async () => {
        const terms = await api(
          admin,
          "/" + room.id + "/protections/agreements",
          "POST",
          {
            name: "P5 terms",
            content: "P5 test agreement",
            contentType: "TEXT",
          },
        );
        const settings = {
          enableWatermark: false,
          watermarkConfig: {
            text: "Confidential",
            isTiled: true,
            position: "middle-center",
            opacity: 0.5,
            color: "#333333",
            fontSize: 12,
            rotation: 30,
          },
          enableAgreement: true,
          agreementId: terms.id,
          enableNotification: false,
        };
        await api(
          admin,
          "/" + room.id + "/protections/" + link.id,
          "PATCH",
          settings,
        );
        await api(
          a,
          "/shared/" + link.id + "/questions",
          "POST",
          { content: "Before NDA" },
          428,
        );
        for (const c of [a, b])
          await api(c, "/shared/" + link.id + "/agreement", "POST", {
            agreementId: terms.id,
            signerName: c === a ? "Viewer A" : "Viewer B",
            accepted: true,
          });
        const viewed = await core(a, {
          viewType: "DOCUMENT_VIEW",
          documentVersionId: docs[1].versions[0].id,
          email: emailA,
          hasPages: false,
        });
        for (let i = 0; i < 2; i++) {
          const r = await a.request.post(base + "/api/links/download", {
            data: { linkId: link.id, viewId: viewed.viewId },
          });
          assert.equal(r.status(), 200);
        }
        const r = await a.request.post(
          base + "/api/links/download/dataroom-document",
          { data: { linkId: link.id, documentId: docs[1].id } },
        );
        assert.equal(r.status(), 200);
        await api(admin, "/" + room.id + "/protections/" + link.id, "PATCH", {
          ...settings,
          enableWatermark: true,
        });
        const protectedRoute = await a.request.post(
            base + "/api/links/download/dataroom-document",
            { data: { linkId: link.id, documentId: docs[1].id } },
          ),
          url = (await protectedRoute.json()).downloadUrl;
        const file = await a.request.get(url);
        assert.equal(file.status(), 200);
        assert.match(file.headers()["content-type"], /pdf/);
        await api(a, "/shared/" + link.id + "/questions", "POST", {
          content: questionText,
          dataroomDocumentId: assignments[0].id,
          receiveNotifications: false,
        });
        const output = await service(
            credentialA,
            "/rooms/" + room.id + "/activity",
          ),
          ownerAnalytics = await api(admin, "/" + room.id + "/analytics");
        assert.deepEqual(output, ownerAnalytics);
        const sql = await sourceVisitors(),
          mapped = output.visitors
            .map((v) => ({
              viewerId: v.viewerId,
              email: v.email,
              name: v.name,
              hasVerifiedVisit: v.hasVerifiedVisit,
              firstSeen: v.firstSeen,
              lastSeen: v.lastSeen,
              roomEntries: v.roomEntries,
              documentViews: v.documentViews,
              distinctDocuments: v.distinctDocumentIds.length,
              downloads: v.downloads,
            }))
            .sort((x, y) => x.viewerId.localeCompare(y.viewerId));
        assert.deepEqual(mapped, sql);
        const roster = await service(
          credentialA,
          "/rooms/" + room.id + "/invitations",
        );
        assert.equal(roster.investors.length, 2);
        assert.ok(
          roster.investors.every(
            (i) => i.firstVerifiedEntryAt && i.agreements.length === 1,
          ),
        );
        assert.ok(!JSON.stringify([roster, output]).includes(questionText));
        const downloadEvents = await prisma.roomIntegrationEvent.findMany({
          where: {
            bindingId: storedBinding.id,
            eventType: "document.downloaded",
          },
        });
        assert.equal(downloadEvents.length, 4);
        assert.equal(
          output.visitors.reduce((n, v) => n + v.downloads, 0),
          3,
        );
        await api(admin, "/" + room.id + "/archive", "PATCH", {
          archived: true,
        });
        const archived = await service(credentialA, "/rooms/" + room.id);
        assert.equal(archived.room.status, "archived");
        await service(
          credentialA,
          "/rooms/" + room.id + "/invitations",
          "POST",
          { recipients: [{ email: emailA }] },
          409,
        );
        assert.equal(
          (await service(credentialA, "/rooms/" + room.id + "/activity"))
            .sourceRowCount,
          0,
        );
        assert.deepEqual(
          await service(
            credentialA,
            "/rooms/" + room.id + "/activity?history=true",
          ),
          await api(admin, "/" + room.id + "/analytics?history=true"),
        );
        await api(admin, "/" + room.id + "/archive", "PATCH", {
          archived: false,
        });
        fs.writeFileSync(
          out + "/readback-reconciliation.json",
          JSON.stringify(
            { sql, api: mapped, ownerAnalytics, integration: output, roster },
            null,
            2,
          ),
        );
        return {
          sql,
          api: mapped,
          ownerExactlyEqual: true,
          roster,
          downloadEvents: 4,
          recordedDownloads: 3,
          archivedStatus: "archived",
          archivedActivityRows: 0,
          archivedHistoryEqual: true,
          noQuestionText: true,
        };
      },
    );
    await check(
      "E5/E7: DDAT stand-in receives signed whitelisted events; real 500 is durably retried",
      async () => {
        await waitFor(
          async () => {
            await Promise.all([
              runIntegrationWorker({ allowLocalTestEndpoint: true }),
              runIntegrationWorker({ allowLocalTestEndpoint: true }),
            ]);
            const count = await prisma.roomIntegrationEvent.count({
              where: {
                bindingId: storedBinding.id,
                state: { not: "DELIVERED" },
              },
            });
            return count === 0;
          },
          "normal retry deadline and delivery",
          120000,
        );
        assert.deepEqual(receiverErrors, []);
        const events = await prisma.roomIntegrationEvent.findMany({
          where: { bindingId: storedBinding.id },
          include: { attempts: { orderBy: { attemptNumber: "asc" } } },
        });
        assert.deepEqual(
          [...new Set(events.map((e) => e.eventType))].sort(),
          [
            "agreement.completed",
            "document.downloaded",
            "question.asked",
            "room.first_visit",
          ].sort(),
        );
        assert.equal(
          events.filter((e) => e.eventType === "room.first_visit").length,
          2,
        );
        const failed = received.find((r) => r.status === 500),
          same = received.filter((r) => r.payload.id === failed.payload.id);
        assert.equal(same.length, 2);
        assert.equal(same[0].raw, same[1].raw);
        assert.ok(
          new Date(same[1].receivedAt) - new Date(same[0].receivedAt) >= 45000,
        );
        const retryLog = events.find((e) => e.id === failed.payload.id);
        assert.ok(
          new Date(retryLog.attempts[1].startedAt).getTime() >=
            new Date(retryLog.firstEligibleAt).getTime() + 60000,
        );
        assert.deepEqual(
          retryLog.attempts.map((a) => a.httpStatus),
          [500, 204],
        );
        assert.deepEqual(
          retryLog.attempts.map((a) => a.outcome),
          ["RETRYABLE", "DELIVERED"],
        );
        const before = received.length;
        await assert.rejects(() => postWebhook(endpoint, "{}", {}, false));
        assert.equal(received.length, before);
        const examples = Object.fromEntries(
          [
            "room.first_visit",
            "agreement.completed",
            "document.downloaded",
            "question.asked",
          ].map((type) => [
            type,
            received.find((r) => r.payload.type === type && r.status === 204),
          ]),
        );
        assert.ok(
          Object.values(examples).every(
            (x) => x.signatureValid && x.payload.partition === "volantyx",
          ),
        );
        fs.writeFileSync(
          out + "/webhooks.json",
          JSON.stringify(
            {
              harness: "DDAT stand-in, not the real DDAT platform",
              examples,
              received,
              events: events.map(({ payloadHash, ...e }) => ({
                ...e,
                payloadHash: Buffer.from(payloadHash).toString("hex"),
              })),
            },
            null,
            2,
          ),
        );
        return {
          harness: "DDAT stand-in only",
          eventTypes: Object.keys(examples),
          examples,
          forcedFailure: {
            id: failed.payload.id,
            attempts: retryLog.attempts,
            bodyIdentical: true,
          },
          events: events.length,
          attempts: received.length,
          privateDestinationRefused: true,
          contractSpotChecks: [
            "idempotent reissuance",
            "foreign room equals nonexistent",
            "raw-body HMAC signed event",
          ],
        };
      },
    );
  } catch (e) {
    runError = e.stack;
    console.error(e.stack);
    process.exitCode = 1;
  } finally {
    try {
      if (browser) {
        for (const c of browser.contexts())
          for (const cookie of await c.cookies())
            if (
              cookie.name.startsWith("pm_drs_") &&
              !cookie.name.startsWith("pm_drs_flag_")
            )
              tokens.push(cookie.value);
        await browser.close();
      }
      for (const token of tokens) await redis.del("dataroom_session:" + token);
      const ids = teams.map((t) => t.id),
        partitions = await prisma.roomIntegrationPartition.findMany({
          where: { teamId: { in: ids } },
        }),
        pids = partitions.map((p) => p.id);
      const whereBinding = { binding: { teamId: { in: ids } } };
      await prisma.roomIntegrationDeliveryAttempt.deleteMany({
        where: { event: whereBinding },
      });
      await prisma.roomIntegrationEvent.deleteMany({ where: whereBinding });
      await prisma.roomIntegrationInvite.deleteMany({ where: whereBinding });
      await prisma.roomIntegrationBinding.deleteMany({
        where: { teamId: { in: ids } },
      });
      await prisma.roomIntegrationCredential.deleteMany({
        where: { partitionId: { in: pids } },
      });
      await prisma.roomIntegrationPartition.deleteMany({
        where: { teamId: { in: ids } },
      });
      for (const t of teams) {
        const vs = await prisma.viewer.findMany({ where: { teamId: t.id } });
        for (const v of vs) {
          await redis.del("viewer_sessions:" + v.id);
          for (const id of linkIds)
            await prisma.verificationToken.deleteMany({
              where: {
                identifier: {
                  in: [
                    `otp:${id}:${v.email}`,
                    `link-verification:${id}:${t.id}:${v.email}`,
                  ],
                },
              },
            });
        }
        await prisma.team.delete({ where: { id: t.id } });
      }
      for (const id of createdUsers)
        await prisma.user.delete({ where: { id } });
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
    if (receiver) await new Promise((r) => receiver.close(r));
    await prisma.$disconnect();
    fs.writeFileSync(
      out + "/results.json",
      JSON.stringify(
        {
          checkedAt: new Date().toISOString(),
          harness: "DDAT stand-in only",
          results,
          ...(runError && { error: runError }),
        },
        null,
        2,
      ),
    );
  }
})();
