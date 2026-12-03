/* Isolated migration/rollback proof. Never drops or rolls back the app database. */
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  cp = require("node:child_process");
const root = path.resolve(__dirname, "../../.."),
  out = process.env.P3_MIGRATION_RESULTS || "/tmp/rooms-p3-migration",
  name = "20261203140000_add_dataroom_archived_at";
fs.mkdirSync(out, { recursive: true });
const stage = fs.mkdtempSync(path.join(out, "fresh-")),
  db = "p3_archive_" + Date.now();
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
  for (const file of fs.readdirSync(path.join(root, "prisma/schema"))) {
    let text = fs.readFileSync(path.join(root, "prisma/schema", file), "utf8");
    if (file === "dataroom.prisma")
      text = text.replace(/^\s*archivedAt\s+DateTime\?\s*\n/m, "");
    fs.writeFileSync(path.join(base, file), text);
  }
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
      `SELECT count(*) FROM information_schema.columns WHERE table_name='Dataroom' AND column_name='archivedAt'`,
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
      `SELECT data_type || ':' || is_nullable FROM information_schema.columns WHERE table_name='Dataroom' AND column_name='archivedAt'`,
    ),
    "timestamp without time zone:YES",
  );
  const reverse = prisma([
    "migrate",
    "diff",
    "--from-schema-datamodel",
    path.join(root, "prisma/schema"),
    "--to-schema-datamodel",
    base,
    "--script",
  ]);
  fs.writeFileSync(path.join(out, "rollback.sql"), reverse);
  assert.match(reverse, /DROP COLUMN "archivedAt"/);
  assert.equal((reverse.match(/ALTER TABLE/g) || []).length, 1);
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
      `SELECT count(*) FROM information_schema.columns WHERE table_name='Dataroom' AND column_name='archivedAt'`,
    ),
    "0",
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
      `SELECT count(*) FROM information_schema.columns WHERE table_name='Dataroom' AND column_name='archivedAt'`,
    ),
    "1",
  );
  fs.writeFileSync(
    path.join(out, "results.json"),
    JSON.stringify(
      {
        migration: name,
        freshBaselineApplied: true,
        nullableTimestampAdded: true,
        reverseSql: reverse,
        rollbackTested: true,
        forwardRestored: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS fresh ed487282 schema + one archive migration + Prisma diff/db-execute rollback and forward replay",
  );
} finally {
  docker(["dropdb", "-U", "papermark", "--if-exists", db]);
}
