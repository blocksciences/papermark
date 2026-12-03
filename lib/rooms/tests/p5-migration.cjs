/* Isolated migration/rollback proof. Never drops or rolls back the app database. */
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  cp = require("node:child_process");
const root = path.resolve(__dirname, "../../.."),
  out = process.env.P5_MIGRATION_RESULTS || "/tmp/rooms-p5-migration",
  name = "20261203190000_add_room_integration";
fs.mkdirSync(out, { recursive: true });
const stage = fs.mkdtempSync(path.join(out, "fresh-")),
  db = "p5_integration_" + Date.now();
const env = { ...process.env };
for (const key of [
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_TLS",
  "DOCKER_TLS_VERIFY",
  "DOCKER_CERT_PATH",
])
  delete env[key];
function docker(args, input) {
  return cp.execFileSync(
    "docker",
    [
      "--host=unix:///var/run/docker.sock",
      "exec",
      "-i",
      "papermark-cloud-postgres-1",
      ...args,
    ],
    { env, input, encoding: "utf8" },
  );
}
for (const key of ["POSTGRES_PRISMA_URL", "POSTGRES_PRISMA_URL_NON_POOLING"]) {
  const url = new URL(env[key]);
  url.pathname = "/" + db;
  env[key] = url.toString();
}
function prisma(args) {
  return cp.execFileSync(
    process.execPath,
    [path.join(root, "node_modules/prisma/build/index.js"), ...args],
    { env, cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
}
function sql(query) {
  return docker(["psql", "-U", "papermark", "-d", db, "-Atc", query]).trim();
}
try {
  docker(["createdb", "-U", "papermark", db]);
  const base = path.join(stage, "schema");
  fs.mkdirSync(base);
  const files = cp
    .execFileSync(
      "git",
      ["ls-tree", "-r", "--name-only", "cf288bfb", "prisma/schema"],
      { cwd: root, encoding: "utf8" },
    )
    .trim()
    .split("\n");
  for (const file of files)
    fs.writeFileSync(
      path.join(base, path.basename(file)),
      cp.execFileSync("git", ["show", "cf288bfb:" + file], { cwd: root }),
    );
  fs.cpSync(
    path.join(root, "prisma/migrations"),
    path.join(stage, "migrations"),
    { recursive: true, filter: (src) => path.basename(src) !== name },
  );
  fs.writeFileSync(
    path.join(out, "baseline-deploy.log"),
    prisma(["migrate", "deploy", "--schema", base]),
  );
  assert.equal(
    sql(
      `SELECT count(*) FROM information_schema.tables WHERE table_name LIKE 'RoomIntegration%'`,
    ),
    "0",
  );
  fs.cpSync(
    path.join(root, "prisma/migrations", name),
    path.join(stage, "migrations", name),
    { recursive: true },
  );
  fs.writeFileSync(
    path.join(out, "archive-deploy.log"),
    prisma(["migrate", "deploy", "--schema", base]),
  );
  assert.equal(
    sql(
      `SELECT count(*) FROM information_schema.tables WHERE table_name LIKE 'RoomIntegration%'`,
    ),
    "6",
  );
  sql(`INSERT INTO "Team" (id,name,"updatedAt","ignoredDomains","globalBlockList") VALUES ('p5a','A',now(),'{}','{}'),('p5b','B',now(),'{}','{}');
  INSERT INTO "Dataroom" (id,"pId",name,"teamId","updatedAt") VALUES ('p5room','p5pub','P5','p5a',now());
  INSERT INTO "Link" (id,"dataroomId","teamId","linkType","allowList","denyList","updatedAt") VALUES ('p5link','p5room','p5a','DATAROOM_LINK','{}','{}',now());
  INSERT INTO "RoomIntegrationPartition" (id,"teamId","updatedAt") VALUES ('volantyx','p5a',now()),('neura','p5b',now());
  INSERT INTO "RoomIntegrationBinding" (id,"partitionId","teamId","roomId","primaryLinkId","externalReference","issuanceId","canonicalRequestHash") VALUES ('p5binding','volantyx','p5a','p5room','p5link','ext','issue',decode(repeat('00',32),'hex'));`);
  for (const query of [
    `UPDATE "RoomIntegrationPartition" SET "teamId"='p5b' WHERE id='volantyx'`,
    `UPDATE "Dataroom" SET "teamId"='p5b' WHERE id='p5room'`,
    `UPDATE "RoomIntegrationBinding" SET "partitionId"='neura' WHERE id='p5binding'`,
    `INSERT INTO "RoomIntegrationPartition" (id,"teamId","updatedAt") VALUES ('other','p5a',now())`,
  ])
    assert.throws(() => sql(query));
  const reverse =
    "DROP FUNCTION IF EXISTS room_integration_guard() CASCADE;\n" +
    prisma([
      "migrate",
      "diff",
      "--from-schema-datamodel",
      path.join(root, "prisma/schema"),
      "--to-schema-datamodel",
      base,
      "--script",
    ]);
  fs.writeFileSync(path.join(out, "rollback.sql"), reverse);
  assert.match(reverse, /DROP TABLE "RoomIntegrationBinding"/);
  assert.equal((reverse.match(/DROP TABLE/g) || []).length, 6);
  prisma([
    "db",
    "execute",
    "--schema",
    base,
    "--file",
    path.join(out, "rollback.sql"),
  ]);
  assert.equal(
    sql(
      `SELECT count(*) FROM information_schema.tables WHERE table_name LIKE 'RoomIntegration%'`,
    ),
    "0",
  );
  assert.equal(
    sql(`SELECT count(*) FROM "Dataroom" WHERE id='p5room' AND "teamId"='p5a'`),
    "1",
  );
  assert.equal(
    sql(`SELECT count(*) FROM "Team" WHERE id IN ('p5a','p5b')`),
    "2",
  );
  // A successful Prisma migration has no built-in down command. Reapply forward SQL after testing diff/db-execute reversal.
  prisma([
    "db",
    "execute",
    "--schema",
    base,
    "--file",
    path.join(root, "prisma/migrations", name, "migration.sql"),
  ]);
  assert.equal(
    sql(
      `SELECT count(*) FROM information_schema.tables WHERE table_name LIKE 'RoomIntegration%'`,
    ),
    "6",
  );
  fs.writeFileSync(
    path.join(out, "results.json"),
    JSON.stringify(
      {
        migration: name,
        freshBaselineApplied: true,
        sixIntegrationTables: true,
        reverseSql: reverse,
        ownershipAndImmutabilityProven: true,
        existingDataPreserved: true,
        rollbackTested: true,
        forwardRestored: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS P4 baseline + approved P5 six-table migration + rollback and forward replay",
  );
} finally {
  docker(["dropdb", "-U", "papermark", "--if-exists", db]);
}
