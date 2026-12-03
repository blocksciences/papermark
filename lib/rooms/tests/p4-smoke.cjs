/* P4 black-box acceptance. Real notifications require explicit authorized inboxes; all application fixtures are removed. */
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
  out = process.env.P4_RESULTS_DIR || "/tmp/rooms-p4-results",
  serverLog =
    process.env.P4_SERVER_LOG || "/workspace/papermark-cloud/logs/p4-next.log";
fs.mkdirSync(out, { recursive: true });
const results = [],
  keys = [],
  createdUsers = [],
  tokens = [],
  linkIds = [];
let browser, team, room, link, runError;
const emailA = process.env.P4_RECIPIENT_A,
  emailB = process.env.P4_RECIPIENT_B;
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
    .getByRole("heading", { name: "P4 Test Room", exact: true })
    .waitFor({ timeout: 120000 });
  return page;
}
async function document(owner, label) {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]).drawText(label, { x: 50, y: 650 });
  const id = "doc_p4_" + crypto.randomUUID(),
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
function notifications() {
  if (!link) return [];
  return fs
    .readFileSync(serverLog, "utf8")
    .split("\n")
    .flatMap((line) => {
      const prefix = "ROOM_CONVERSATION_NOTIFICATION ",
        i = line.indexOf(prefix);
      if (i < 0) return [];
      try {
        const e = JSON.parse(line.slice(i + prefix.length));
        return e.linkId === link.id ? [e] : [];
      } catch {
        return [];
      }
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
(async () => {
  try {
    assert.equal(
      process.env.P4_REAL_MAIL,
      "1",
      "Set P4_REAL_MAIL=1 only for an authorized real notification run.",
    );
    assert.ok(emailA && emailB && emailA !== emailB);
    require("tsx/cjs");
    assert.equal(
      (await require("../mail.tsx").verifiedRoomSender()).from,
      "Data Room <invitations@ddatcorp.com>",
    );
    const owner = await user(emailA, "P4 Owner A"),
      member = await user(emailB, "P4 Team B"),
      outsider = await user(
        "p4-outside-" + crypto.randomUUID() + "@example.invalid",
        "Outside",
      );
    team = await prisma.team.create({
      data: {
        name: "P4 Local Team",
        plan: "free",
        users: {
          create: [
            { userId: owner.id, role: "ADMIN" },
            { userId: member.id, role: "MEMBER" },
          ],
        },
      },
    });
    browser = await chromium.launch({
      executablePath: "/usr/bin/chromium",
      headless: true,
      args: ["--no-sandbox"],
    });
    const admin = await browser.newContext(),
      foreign = await browser.newContext(),
      stranger = await browser.newContext(),
      a = visitorContext(await browser.newContext()),
      b = visitorContext(await browser.newContext()),
      a2 = visitorContext(await browser.newContext());
    await login(admin, owner);
    await login(foreign, outsider);
    room = await api(admin, "", "POST", {
      teamId: team.id,
      name: "P4 Test Room",
    });
    const baseRoom = "/" + room.id;
    const docs = [];
    for (const label of [
      "Review policy",
      "Financial overview",
      "Restricted exhibit",
    ])
      docs.push(await document(owner, label));
    const assignments = [];
    for (const doc of docs)
      assignments.push(
        await api(admin, baseRoom + "/documents", "POST", {
          documentId: doc.id,
          folderId: null,
        }),
      );
    link = await api(admin, baseRoom + "/links", "POST", {
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      emailAuthenticated: true,
    });
    linkIds.push(link.id);
    const groups = [];
    for (const name of ["P4 Group A", "P4 Group B"])
      groups.push(
        await api(admin, baseRoom + "/access/groups", "POST", { name }),
      );
    const viewers = [];
    for (const [i, email] of [emailA, emailB].entries())
      viewers.push(
        await prisma.viewer.create({
          data: {
            teamId: team.id,
            email,
            groups: { create: { groupId: groups[i].id } },
          },
        }),
      );
    for (const [i, g] of groups.entries())
      await api(
        admin,
        baseRoom + "/access/groups/" + g.id + "/permissions",
        "PUT",
        {
          permissions: assignments.map((x, j) => ({
            itemId: x.id,
            itemType: "DATAROOM_DOCUMENT",
            canView: j === 0 || (i === 0 && j === 1),
            canDownload: j === 1 && i === 0,
          })),
        },
      );
    const pageA = await verify(a, emailA),
      pageB = await verify(b, emailB);
    // The core intentionally permits only one OTP per email/link per 30 seconds.
    await pause(31000);
    await verify(a2, emailA);
    const rootA = (await api(a, "/shared/" + link.id)).viewId;
    await prisma.view.update({
      where: { id: rootA },
      data: { viewerName: "Viewer A" },
    });
    const viewedA = await core(a, {
      viewType: "DOCUMENT_VIEW",
      documentVersionId: docs[0].versions[0].id,
      email: emailA,
      hasPages: false,
    });
    await core(a, {
      viewType: "DOCUMENT_VIEW",
      documentVersionId: docs[1].versions[0].id,
      email: emailA,
      hasPages: false,
    });
    await core(b, {
      viewType: "DOCUMENT_VIEW",
      documentVersionId: docs[0].versions[0].id,
      email: emailB,
      hasPages: false,
    });
    const legacy = await a.request.post(
      base + "/api/links/download/dataroom-document",
      { data: { linkId: link.id, documentId: docs[1].id }, timeout: 120000 },
    );
    assert.equal(legacy.status(), 200);
    const generic = await a.request.post(base + "/api/links/download", {
      data: { linkId: link.id, viewId: viewedA.viewId },
      timeout: 120000,
    });
    assert.equal(generic.status(), 403); // view-only still refuses
    const historical = [];
    for (const [i, v] of viewers.entries()) {
      const oldLink = await prisma.link.create({
        data: {
          teamId: team.id,
          dataroomId: room.id,
          linkType: "DATAROOM_LINK",
          audienceType: "GROUP",
          groupId: groups[i].id,
          ownerId: owner.id,
          allowList: [],
          denyList: [],
          enableNotification: false,
        },
      });
      linkIds.push(oldLink.id);
      const t = new Date("2026-12-01T10:00:00Z");
      const root = await prisma.view.create({
        data: {
          linkId: oldLink.id,
          dataroomId: room.id,
          teamId: team.id,
          viewerId: v.id,
          viewerEmail: v.email,
          viewerName: i ? "Viewer B" : "Viewer A",
          verified: true,
          groupId: groups[i].id,
          viewType: "DATAROOM_VIEW",
          viewedAt: t,
        },
      });
      historical.push(root);
      await prisma.view.create({
        data: {
          linkId: oldLink.id,
          dataroomId: room.id,
          teamId: team.id,
          viewerId: v.id,
          viewerEmail: v.email,
          verified: true,
          groupId: groups[i].id,
          viewType: "DOCUMENT_VIEW",
          documentId: docs[i].id,
          dataroomViewId: root.id,
          viewedAt: new Date(t.getTime() + 10000),
          ...(i === 1 && { downloadedAt: new Date(t.getTime() + 20000) }),
        },
      });
      if (i === 0)
        await prisma.view.create({
          data: {
            linkId: oldLink.id,
            dataroomId: room.id,
            viewerId: v.id,
            viewerEmail: v.email,
            verified: true,
            groupId: groups[i].id,
            viewType: "DOCUMENT_VIEW",
            documentId: docs[1].id,
            dataroomViewId: root.id,
            viewedAt: new Date(t.getTime() + 30000),
            downloadedAt: new Date(t.getTime() + 30000),
            downloadType: "SINGLE",
          },
        });
    }
    const archived = await prisma.view.create({
      data: {
        linkId: link.id,
        dataroomId: room.id,
        teamId: team.id,
        viewerId: viewers[0].id,
        viewerEmail: emailA,
        verified: true,
        documentId: docs[2].id,
        isArchived: true,
        viewType: "DOCUMENT_VIEW",
      },
    });
    await prisma.viewerGroupMembership.create({
      data: { viewerId: viewers[0].id, groupId: groups[1].id },
    });
    const config = {
      text: "Confidential",
      isTiled: true,
      position: "middle-center",
      rotation: 30,
      color: "#333333",
      fontSize: 12,
      opacity: 0.5,
    };
    let agreementId = null;
    async function settings(notify) {
      return api(admin, baseRoom + "/protections/" + link.id, "PATCH", {
        enableWatermark: true,
        watermarkConfig: config,
        enableAgreement: !!agreementId,
        agreementId,
        enableNotification: notify,
      });
    }
    await settings(false);
    assert.equal(
      (await api(admin, baseRoom + "/analytics")).protectedDownloadCoverage
        .firstAvailableRecord,
      null,
    );
    const beforeProtected = await prisma.view.count({
      where: {
        dataroomId: room.id,
        downloadMetadata: { path: ["source"], equals: "rooms-protected-file" },
      },
    });
    const protectedRoute = await a.request.post(
      base + "/api/links/download/dataroom-document",
      { data: { linkId: link.id, documentId: docs[1].id }, timeout: 120000 },
    );
    const protectedUrl = (await protectedRoute.json()).downloadUrl;
    assert.ok(protectedUrl.includes("/api/rooms/file/"));
    const bytes = await a.request.get(protectedUrl);
    assert.equal(bytes.status(), 200);
    assert.match(bytes.headers()["content-type"], /application\/pdf/);
    const audit = await prisma.view.findFirstOrThrow({
      where: {
        dataroomId: room.id,
        downloadMetadata: { path: ["source"], equals: "rooms-protected-file" },
      },
    });
    assert.equal(
      await prisma.view.count({
        where: {
          dataroomId: room.id,
          downloadMetadata: {
            path: ["source"],
            equals: "rooms-protected-file",
          },
        },
      }),
      beforeProtected + 1,
    );
    assert.equal(audit.dataroomViewId, rootA);
    assert.equal(audit.viewerId, viewers[0].id);
    assert.equal(audit.downloadType, "SINGLE");
    const manager = await admin.newPage();
    await manager.goto(base + "/rooms/" + room.id, { timeout: 120000 });
    await manager
      .getByRole("heading", { name: "Room analytics", exact: true })
      .waitFor({ timeout: 120000 });
    await check(
      "D1: visitor analytics exactly reconcile to SQL, with recorded and current groups separate",
      async () => {
        const sql = await sourceVisitors(),
          data = await api(admin, baseRoom + "/analytics");
        const output = data.visitors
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
        assert.deepEqual(output, sql);
        const va = data.visitors.find((v) => v.viewerId === viewers[0].id);
        assert.deepEqual(
          va.recordedGroups.map((g) => g.id),
          [groups[0].id],
        );
        assert.deepEqual(
          va.currentGroups.map((g) => g.id).sort(),
          groups.map((g) => g.id).sort(),
        );
        const recorded = await api(
            admin,
            baseRoom +
              "/analytics?groupId=" +
              groups[1].id +
              "&groupMode=recorded",
          ),
          current = await api(
            admin,
            baseRoom +
              "/analytics?groupId=" +
              groups[1].id +
              "&groupMode=current",
          );
        assert.equal(recorded.visitors.length, 1);
        assert.equal(current.visitors.length, 2);
        const dated = await api(
          admin,
          baseRoom +
            "/analytics?from=2026-12-01T00%3A00%3A00Z&to=2026-12-02T00%3A00%3A00Z",
        );
        const direct = await prisma.view.count({
          where: {
            dataroomId: room.id,
            isArchived: false,
            viewedAt: {
              gte: new Date("2026-12-01"),
              lt: new Date("2026-12-02"),
            },
          },
        });
        assert.equal(dated.sourceRowCount, direct);
        await api(b, baseRoom + "/analytics", "GET", undefined, 401);
        await api(foreign, baseRoom + "/analytics", "GET", undefined, 403);
        await manager
          .getByRole("table", { name: "Visitor analytics" })
          .waitFor();
        await manager.screenshot({
          path: out + "/analytics.png",
          fullPage: true,
        });
        fs.writeFileSync(
          out + "/visitor-reconciliation.json",
          JSON.stringify({ sql, api: output, fullApi: data }, null, 2),
        );
        return {
          sql,
          api: output,
          currentVsRecordedGroupFiltering: true,
          dateFilteredSourceRows: direct,
          visitorApiStatus: 401,
          crossTeamStatus: 403,
          protectedDownloadAudit: {
            id: audit.id,
            dataroomViewId: audit.dataroomViewId,
            downloadType: audit.downloadType,
            downloadedAt: audit.downloadedAt,
            coverage: data.protectedDownloadCoverage,
          },
        };
      },
    );
    await check(
      "D2: document metrics and session timelines reconcile; archived views are excluded",
      async () => {
        const sql = await sourceDocuments(),
          data = await api(admin, baseRoom + "/analytics");
        const output = data.documents
          .map((d) => ({
            documentId: d.id,
            views: d.views,
            uniqueViewers: d.uniqueViewers,
            downloads: d.downloads,
            lastViewed: d.lastViewed,
          }))
          .sort((x, y) => x.documentId.localeCompare(y.documentId));
        assert.deepEqual(output, sql);
        assert.ok(!data.visitors.some((v) => v.rowIds.includes(archived.id)));
        const session = data.sessions.find((s) => s.id === historical[0].id);
        assert.equal(session.entryIncluded, true);
        assert.equal(session.events.length, 3);
        fs.writeFileSync(
          out + "/document-reconciliation.json",
          JSON.stringify({ sql, api: output, session }, null, 2),
        );
        return {
          sql,
          api: output,
          oneSession: session,
          excludedArchivedView: archived.id,
        };
      },
    );
    await check(
      "D3: exact unavailable label, without invented page metrics",
      async () => {
        const label =
          "Page-level views and reading time are unavailable in this deployment.";
        await manager.getByText(label, { exact: true }).waitFor();
        const data = await api(admin, baseRoom + "/analytics");
        assert.equal(data.pageAnalytics, label);
        assert.equal(data.pages, undefined);
        return { label, captureImplemented: false, migrationCreated: false };
      },
    );
    const terms = await api(
      admin,
      baseRoom + "/protections/agreements",
      "POST",
      {
        name: "P4 NDA",
        content: "Keep this room confidential.",
        contentType: "TEXT",
      },
    );
    agreementId = terms.id;
    await settings(false);
    await api(a, "/shared/" + link.id + "/questions", "GET", undefined, 428);
    await api(a, "/shared/" + link.id + "/faqs", "GET", undefined, 428);
    for (const [context, name] of [
      [a, "Viewer A"],
      [b, "Viewer B"],
    ])
      await api(context, "/shared/" + link.id + "/agreement", "POST", {
        agreementId,
        signerName: name,
        accepted: true,
      });
    const qRoom = "Private room question from " + emailA,
      qDoc = "Can " + emailA + " review the policy?";
    let roomQuestion, docQuestion;
    await check(
      "D4: verified viewer asks room/document questions; unverified and denied-document asks fail",
      async () => {
        await api(
          stranger,
          "/shared/" + link.id + "/questions",
          "POST",
          { content: "Unverified question" },
          401,
        );
        await api(
          b,
          "/shared/" + link.id + "/questions",
          "POST",
          {
            content: "Denied document question",
            dataroomDocumentId: assignments[1].id,
          },
          403,
        );
        await api(
          a,
          "/shared/" + link.id + "/questions",
          "POST",
          {
            content: "Bad page",
            dataroomDocumentId: assignments[0].id,
            pageNumber: 99,
          },
          400,
        );
        await settings(true);
        roomQuestion = await api(
          a,
          "/shared/" + link.id + "/questions",
          "POST",
          { content: qRoom, receiveNotifications: true },
        );
        docQuestion = await api(
          a,
          "/shared/" + link.id + "/questions",
          "POST",
          {
            content: qDoc,
            dataroomDocumentId: assignments[1].id,
            pageNumber: 1,
            receiveNotifications: true,
          },
        );
        const inbox = await api(admin, baseRoom + "/questions");
        assert.equal(inbox.questions.length, 2);
        assert.ok(
          inbox.questions.every(
            (q) =>
              q.status === "unanswered" && q.internalParticipantCount === 1,
          ),
        );
        const source = await prisma.dataroomQuestion.findUniqueOrThrow({
          where: { id: docQuestion.id },
          include: {
            conversations: {
              include: {
                initialView: true,
                messages: true,
                participants: true,
              },
            },
          },
        });
        assert.equal(source.createdByUserId, null);
        assert.equal(source.conversations[0].initialViewId, rootA);
        assert.equal(source.conversations[0].initialView.verified, true);
        assert.equal(
          source.conversations[0].messages[0].viewerId,
          viewers[0].id,
        );
        assert.equal(source.documentPageNumber, 1);
        assert.equal(
          await prisma.dataroomQuestionAssignment.count({
            where: { questionId: { in: [roomQuestion.id, docQuestion.id] } },
          }),
          0,
        );
        return {
          questionIds: [roomQuestion.id, docQuestion.id],
          status: "unanswered",
          documentContext: {
            assignmentId: source.dataroomDocumentId,
            page: source.documentPageNumber,
          },
          authorship: {
            createdByUserId: source.createdByUserId,
            initialViewId: rootA,
            viewerId: source.conversations[0].messages[0].viewerId,
          },
          unverified: 401,
          deniedDocument: 403,
          badPage: 400,
          ndaBeforeAcceptance: 428,
          assignmentRows: 0,
        };
      },
    );
    let answeredMessage;
    await check(
      "D5: exactly-one assignee, conflict repair, answer/status transition, and visitor privacy",
      async () => {
        await api(
          admin,
          baseRoom + "/questions/" + docQuestion.id + "/assignee",
          "PATCH",
          { userId: member.id },
        );
        let inbox = await api(admin, baseRoom + "/questions"),
          q = inbox.questions.find((q) => q.id === docQuestion.id);
        const corrupt = await prisma.conversationParticipant.create({
          data: {
            conversationId: q.conversationId,
            userId: owner.id,
            role: "PARTICIPANT",
            createdAt: new Date("2026-01-01"),
          },
        });
        inbox = await api(admin, baseRoom + "/questions");
        q = inbox.questions.find((q) => q.id === docQuestion.id);
        assert.equal(q.assigneeConflict, true);
        assert.equal(q.assignee.id, owner.id);
        await api(
          admin,
          baseRoom + "/questions/" + docQuestion.id + "/answers",
          "POST",
          { content: "Must repair first" },
          409,
        );
        await manager
          .getByRole("button", { name: "Refresh inbox", exact: true })
          .click();
        await manager
          .getByText(
            "Multiple internal team participants are recorded. Showing the earliest-created; reassign to repair this question.",
            { exact: true },
          )
          .waitFor();
        await manager.screenshot({
          path: out + "/participant-conflict.png",
          fullPage: true,
        });
        await Promise.all([
          api(
            admin,
            baseRoom + "/questions/" + docQuestion.id + "/assignee",
            "PATCH",
            { userId: owner.id },
          ),
          api(
            admin,
            baseRoom + "/questions/" + docQuestion.id + "/assignee",
            "PATCH",
            { userId: member.id },
          ),
        ]);
        assert.equal(
          await prisma.conversationParticipant.count({
            where: { conversationId: q.conversationId, userId: { not: null } },
          }),
          1,
        );
        await api(
          admin,
          baseRoom + "/questions/" + docQuestion.id + "/assignee",
          "PATCH",
          { userId: member.id },
        );
        await api(admin, baseRoom + "/questions/" + docQuestion.id, "PATCH", {
          status: "unanswered",
          priority: "high",
          category: "Policy",
        });
        await manager
          .getByRole("button", { name: "Refresh inbox", exact: true })
          .click();
        const card = manager.getByRole("article").filter({
          has: manager.getByRole("heading", { name: qDoc, exact: true }),
        });
        await card
          .getByLabel("Answer to " + qDoc, { exact: true })
          .fill("The document describes the approved review policy.");
        await card
          .getByRole("button", { name: "Send answer", exact: true })
          .click();
        await waitFor(
          async () =>
            (
              await prisma.dataroomQuestion.findUnique({
                where: { id: docQuestion.id },
              })
            )?.status === "answered",
          "answered status",
        );
        const own = await api(a, "/shared/" + link.id + "/questions");
        assert.equal(
          own.questions.find((q) => q.id === docQuestion.id).status,
          "answered",
        );
        assert.ok(
          own.questions
            .find((q) => q.id === docQuestion.id)
            .messages.some(
              (m) => m.by === "team" && m.content.includes("approved review"),
            ),
        );
        assert.deepEqual(
          (await api(b, "/shared/" + link.id + "/questions")).questions,
          [],
        );
        const other = await b.request.fetch(
          base +
            "/api/rooms/shared/" +
            link.id +
            "/questions/" +
            docQuestion.id +
            "/notifications",
          { method: "PATCH", data: { receiveNotifications: false } },
        );
        assert.equal(other.status(), 404);
        const participants = await prisma.conversationParticipant.findMany({
          where: { conversationId: q.conversationId },
          select: { id: true, userId: true, viewerId: true, role: true },
        });
        assert.equal(participants.filter((p) => p.userId).length, 1);
        assert.equal(participants.find((p) => p.userId).userId, member.id);
        assert.equal(
          participants.find((p) => p.viewerId).viewerId,
          viewers[0].id,
        );
        answeredMessage = own.questions
          .find((q) => q.id === docQuestion.id)
          .messages.find((m) => m.by === "team");
        await waitFor(
          () =>
            notifications().some(
              (n) =>
                n.kind === "answer" && n.eventMessageId === answeredMessage.id,
            ),
          "answer notification ID",
        );
        await settings(false);
        await pageA.reload();
        await pageA
          .getByText(
            "Team: The document describes the approved review policy.",
            { exact: true },
          )
          .waitFor({ timeout: 120000 });
        await pageA.screenshot({
          path: out + "/own-answer.png",
          fullPage: true,
        });
        await pageB.reload();
        assert.equal(await pageB.getByText(qDoc, { exact: true }).count(), 0);
        await settings(true);
        await api(admin, baseRoom + "/questions/" + docQuestion.id, "PATCH", {
          status: "unanswered",
        });
        assert.equal(
          (await api(admin, baseRoom + "/questions")).questions.find(
            (q) => q.id === docQuestion.id,
          ).status,
          "unanswered",
        );
        await api(admin, baseRoom + "/questions/" + docQuestion.id, "PATCH", {
          status: "answered",
        });
        await api(admin, baseRoom + "/archive", "PATCH", { archived: true });
        const before = await prisma.dataroomQuestion.count({
          where: { dataroomId: room.id },
        });
        await api(
          a,
          "/shared/" + link.id + "/questions",
          "POST",
          { content: "Archived ask" },
          404,
        );
        assert.equal(
          await prisma.dataroomQuestion.count({
            where: { dataroomId: room.id },
          }),
          before,
        );
        const current = await api(admin, baseRoom + "/analytics"),
          history = await api(admin, baseRoom + "/analytics?history=true");
        assert.equal(current.sourceRowCount, 0);
        assert.equal(current.activitySuppressed, true);
        assert.ok(history.sourceRowCount > 0);
        await api(admin, baseRoom + "/archive", "PATCH", { archived: false });
        return {
          participants,
          conflict: {
            showedEarliest: owner.id,
            flagged: true,
            answerRefused: 409,
            corruptParticipantId: corrupt.id,
          },
          concurrentReassignmentCount: 1,
          statusTransition: [
            "unanswered",
            "answered",
            "unanswered",
            "answered",
          ],
          answer: answeredMessage,
          secondViewerQuestions: 0,
          secondViewerMutation: 404,
          archivedAsk: 404,
          archivedCurrentRows: 0,
          archivedHistoricalRows: history.sourceRowCount,
        };
      },
    );
    await check(
      "D7: question/answer mail is delivered once and preferences, opt-out, link-off suppress",
      async () => {
        const sent = await waitFor(() => {
          const messages = notifications();
          return messages.filter((x) => x.kind === "question").length >= 2 &&
            messages.some((x) => x.kind === "answer")
            ? messages
            : null;
        }, "conversation notification IDs");
        assert.equal(sent.length, 3, JSON.stringify(sent));
        assert.equal(
          new Set(sent.map((m) => m.eventMessageId + ":" + m.recipient)).size,
          3,
        );
        for (const item of sent)
          item.delivery = await delivered(item.messageId);
        await prisma.notificationPreference.create({
          data: {
            userId: owner.id,
            teamId: team.id,
            type: "CONVERSATION_MESSAGE",
            frequency: "NEVER",
            scope: "ALL",
          },
        });
        const suppressed = await api(
          a,
          "/shared/" + link.id + "/questions",
          "POST",
          {
            content: "Preference suppressed question",
            receiveNotifications: true,
          },
        );
        await api(
          admin,
          baseRoom + "/questions/" + suppressed.id + "/answers",
          "POST",
          { content: "Preference suppressed answer" },
        );
        await pause(3500);
        assert.equal(notifications().length, 3);
        await prisma.notificationPreference.update({
          where: {
            userId_teamId_type: {
              userId: owner.id,
              teamId: team.id,
              type: "CONVERSATION_MESSAGE",
            },
          },
          data: { frequency: "IMMEDIATE" },
        });
        await api(
          a,
          "/shared/" +
            link.id +
            "/questions/" +
            suppressed.id +
            "/notifications",
          "PATCH",
          { receiveNotifications: false },
        );
        await api(
          admin,
          baseRoom + "/questions/" + suppressed.id + "/answers",
          "POST",
          { content: "Viewer opted out" },
        );
        await pause(3000);
        assert.equal(notifications().length, 3);
        await settings(false);
        const off = await api(a, "/shared/" + link.id + "/questions", "POST", {
          content: "Link-off question",
          receiveNotifications: true,
        });
        await api(
          admin,
          baseRoom + "/questions/" + off.id + "/answers",
          "POST",
          { content: "Link-off answer" },
        );
        await pause(3000);
        assert.equal(notifications().length, 3);
        return {
          type: "CONVERSATION_MESSAGE",
          messages: sent,
          preferenceNeverSuppressed: true,
          viewerOptOutSuppressed: true,
          linkOffSuppressed: true,
          noDuplicateEventRecipient: true,
        };
      },
    );
    await check(
      "D6: anonymous room/link/document FAQs, counted opens, and immediate unpublish",
      async () => {
        const publish = {
          editedQuestion: "How does policy review work?",
          answer: "The approved policy describes the process.",
          visibilityMode: "PUBLIC_DATAROOM",
          linkId: null,
          dataroomDocumentId: null,
        };
        await api(
          admin,
          baseRoom + "/questions/" + docQuestion.id + "/faq",
          "POST",
          { ...publish, editedQuestion: "May " + emailA + " review?" },
          400,
        );
        const roomFaq = await api(
            admin,
            baseRoom + "/questions/" + docQuestion.id + "/faq",
            "POST",
            publish,
          ),
          docFaq = await api(
            admin,
            baseRoom + "/questions/" + docQuestion.id + "/faq",
            "POST",
            {
              ...publish,
              editedQuestion: "Which document explains review?",
              visibilityMode: "PUBLIC_DOCUMENT",
              dataroomDocumentId: assignments[1].id,
            },
          ),
          linkFaq = await api(
            admin,
            baseRoom + "/questions/" + docQuestion.id + "/faq",
            "POST",
            {
              ...publish,
              editedQuestion: "What applies to this link?",
              visibilityMode: "PUBLIC_LINK",
              linkId: link.id,
            },
          );
        assert.equal(
          (
            await prisma.dataroomFaqItem.findUnique({
              where: { id: roomFaq.id },
            })
          ).originalQuestion,
          qDoc,
        );
        assert.equal(roomFaq.isAnonymized, true);
        const listing = await api(b, "/shared/" + link.id + "/faqs");
        assert.ok(
          listing.faqs.some((f) => f.id === roomFaq.id) &&
            listing.faqs.some((f) => f.id === linkFaq.id),
        );
        assert.ok(!listing.faqs.some((f) => f.id === docFaq.id));
        await api(
          b,
          "/shared/" + link.id + "/faqs?documentId=" + assignments[1].id,
          "GET",
          undefined,
          403,
        );
        await api(
          b,
          "/shared/" + link.id + "/faqs/" + docFaq.id + "/view",
          "POST",
          {},
          404,
        );
        const answer = await api(
          b,
          "/shared/" + link.id + "/faqs/" + roomFaq.id + "/view",
          "POST",
          {},
        );
        assert.deepEqual(Object.keys(answer).sort(), [
          "answer",
          "id",
          "question",
        ]);
        const payload = JSON.stringify({ listing, answer });
        for (const privateValue of [
          emailA,
          "Viewer A",
          viewers[0].id,
          owner.id,
          docQuestion.id,
          rootA,
        ])
          assert.ok(!payload.includes(privateValue), payload);
        assert.equal(
          (
            await prisma.dataroomFaqItem.findUnique({
              where: { id: roomFaq.id },
            })
          ).viewCount,
          1,
        );
        await pageA
          .getByRole("button", { name: docs[1].name + " (pdf)", exact: true })
          .click();
        await pageA
          .getByRole("heading", { name: docs[1].name, exact: true })
          .waitFor();
        await pageA
          .getByText("Which document explains review?", { exact: true })
          .waitFor();
        const faqCard = pageA.getByRole("article").filter({
          has: pageA.getByRole("heading", {
            name: "Which document explains review?",
            exact: true,
          }),
        });
        await faqCard
          .getByRole("button", { name: "View FAQ", exact: true })
          .click();
        await waitFor(
          async () =>
            (
              await prisma.dataroomFaqItem.findUnique({
                where: { id: docFaq.id },
              })
            ).viewCount === 1,
          "document FAQ open",
        );
        await pageA.screenshot({ path: out + "/faqs.png", fullPage: true });
        await pause(5500);
        assert.equal(
          (
            await prisma.dataroomFaqItem.findUnique({
              where: { id: docFaq.id },
            })
          ).viewCount,
          1,
        );
        const before = await prisma.message.count({
          where: { conversation: { questionId: docQuestion.id } },
        });
        await api(admin, baseRoom + "/faqs/" + docFaq.id, "PATCH", {
          status: "DRAFT",
        });
        await api(
          a,
          "/shared/" +
            link.id +
            "/faqs/" +
            docFaq.id +
            "/view?documentId=" +
            assignments[1].id,
          "POST",
          {},
          404,
        );
        await pageA
          .getByText("Which document explains review?", { exact: true })
          .waitFor({ state: "detached", timeout: 15000 });
        assert.equal(
          await prisma.message.count({
            where: { conversation: { questionId: docQuestion.id } },
          }),
          before,
        );
        const another = await api(admin, baseRoom + "/links", "POST", {
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
          emailAuthenticated: true,
        });
        linkIds.push(another.id);
        const otherPage = await verify(a, emailA, another.id);
        const otherList = await api(a, "/shared/" + another.id + "/faqs");
        assert.ok(otherList.faqs.some((f) => f.id === roomFaq.id));
        assert.ok(!otherList.faqs.some((f) => f.id === linkFaq.id));
        await otherPage.close();
        return {
          roomFaq: roomFaq.id,
          linkFaq: linkFaq.id,
          documentFaq: docFaq.id,
          publicPayload: { listing, answer },
          viewCounts: { room: 1, document: 1 },
          deniedDocumentScope: 403,
          outsideDocumentScope: 404,
          unpublishedStatus: 404,
          sourceMessagesUnchanged: true,
          otherLinkExcludedLinkFaq: true,
          knownIdentityPublicationRefused: 400,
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
        for (const c of browser.contexts()) {
          for (const cookie of await c.cookies())
            if (
              cookie.name.startsWith("pm_drs_") &&
              !cookie.name.startsWith("pm_drs_flag_")
            )
              tokens.push(cookie.value);
        }
        await browser.close();
      }
      for (const token of tokens) await redis.del("dataroom_session:" + token);
      if (team) {
        const viewers = await prisma.viewer.findMany({
          where: { teamId: team.id },
          select: { id: true, email: true },
        });
        for (const v of viewers) {
          await redis.del("viewer_sessions:" + v.id);
          for (const id of linkIds)
            await prisma.verificationToken.deleteMany({
              where: {
                identifier: {
                  in: [
                    `otp:${id}:${v.email}`,
                    `link-verification:${id}:${team.id}:${v.email}`,
                  ],
                },
              },
            });
        }
        await prisma.team.delete({ where: { id: team.id } });
      }
      for (const userId of createdUsers)
        await prisma.user.delete({ where: { id: userId } });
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
          results,
          ...(runError && { error: runError }),
        },
        null,
        2,
      ),
    );
  }
})();
