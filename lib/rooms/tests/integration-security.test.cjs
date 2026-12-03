const assert = require("node:assert/strict"),
  { test } = require("node:test");
process.env.NEXTAUTH_SECRET ||= "local-integration-crypto-test-key-".repeat(2);
require("tsx/cjs");
const {
  sealSecret,
  openSecret,
  encodeCursor,
  decodeCursor,
  signWebhook,
  postWebhook,
} = require("../integration/security.ts");
test("webhook ciphertext rejects tampering, another partition and a different key version", () => {
  const encrypted = sealSecret("volantyx", 1, "random webhook secret");
  assert.ok(!encrypted.includes("random webhook secret"));
  assert.equal(openSecret("volantyx", 1, encrypted), "random webhook secret");
  assert.throws(() => openSecret("neura", 1, encrypted));
  assert.throws(() => openSecret("volantyx", 2, encrypted));
  const parts = encrypted.split(".");
  const bytes = Buffer.from(parts[3], "base64url");
  bytes[0] ^= 1;
  parts[3] = bytes.toString("base64url");
  assert.throws(() => openSecret("volantyx", 1, parts.join(".")));
});
test("authenticated pagination cursors cannot be edited or used by another partition", () => {
  const cursor = encodeCursor("volantyx", {
    id: "binding1",
    createdAt: "2026-12-03T00:00:00.000Z",
  });
  assert.equal(decodeCursor("volantyx", cursor).id, "binding1");
  assert.throws(() => decodeCursor("neura", cursor));
  const [body, signature] = cursor.split(".");
  const modified = Buffer.from(
    JSON.stringify({
      partition: "volantyx",
      id: "binding2",
      createdAt: "2026-12-03T00:00:00.000Z",
    }),
  ).toString("base64url");
  assert.throws(() => decodeCursor("volantyx", modified + "." + signature));
  assert.ok(body);
});
test("signatures bind exact raw bytes and the current attempt timestamp", () => {
  assert.notEqual(
    signWebhook("key", "1", '{"a":1}'),
    signWebhook("key", "1", '{ "a":1}'),
  );
  assert.notEqual(signWebhook("key", "1", "{}"), signWebhook("key", "2", "{}"));
});
test("production sends refuse private destinations, HTTP and credentials before connecting", async () => {
  for (const endpoint of [
    "http://127.0.0.1:1",
    "https://127.0.0.1:1",
    "https://10.0.0.1:1",
    "https://[::1]:1",
    "https://user:pass@example.com",
    "https://example.com/#fragment",
  ])
    await assert.rejects(() => postWebhook(endpoint, "{}", {}));
});
