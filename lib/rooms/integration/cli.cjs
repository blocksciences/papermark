/* Local operator entry point. Never mount this command on an HTTP route. */
require("tsx/cjs");
const prisma = require("../../prisma.ts").default;
const state = require("./state.ts"),
  worker = require("./worker.ts");
async function main() {
  const all = process.argv.slice(2),
    local = all.includes("--allow-local-test-endpoint"),
    watch = all.includes("--watch"),
    [action, ...args] = all.filter((x) => !x.startsWith("--"));
  let result;
  if (action === "provision")
    result = await state.provisionPartition(args[0], args[1], args[2], local);
  else if (action === "credential")
    result = await state.issueCredential(
      args[0],
      args[1] || "DDAT service",
      args[2] ? new Date(args[2]) : undefined,
    );
  else if (action === "revoke")
    result = await prisma.roomIntegrationCredential.update({
      where: { id: args[0] },
      data: { revokedAt: new Date() },
      select: { id: true, revokedAt: true },
    });
  else if (action === "rotate-webhook")
    result = await state.rotateWebhook(args[0], args[1], local);
  else if (action === "enable" || action === "disable")
    result = await prisma.roomIntegrationPartition.update({
      where: { id: args[0] },
      data: { enabled: action === "enable" },
      select: { id: true, enabled: true },
    });
  else if (action === "inspect")
    result = await prisma.roomIntegrationEvent.findMany({
      where: { binding: { partitionId: args[0] } },
      include: { attempts: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  else if (action === "inspect-invitations")
    result = await prisma.roomIntegrationInvite.findMany({
      where: { binding: { partitionId: args[0] } },
      select: {
        id: true,
        normalizedEmail: true,
        state: true,
        invitationId: true,
        providerMessageId: true,
        lastErrorCode: true,
        attemptCount: true,
        leaseUntil: true,
        idempotencyValidUntil: true,
      },
      take: 100,
    });
  else if (action === "replay")
    result = await worker.replayIntegrationEvent(args[0]);
  else if (action === "worker") {
    do {
      const batch = await worker.runIntegrationWorker({
        allowLocalTestEndpoint: local,
      });
      if (batch.length) console.log(JSON.stringify(batch));
      if (watch) await new Promise((r) => setTimeout(r, 1000));
    } while (watch);
    return;
  } else
    throw Error(
      "Usage: provision PARTITION TEAM [ENDPOINT] | credential PARTITION [LABEL] [EXPIRES] | revoke CREDENTIAL_ID | rotate-webhook PARTITION ENDPOINT | enable/disable PARTITION | inspect/inspect-invitations PARTITION | replay EVENT_ID | worker [--watch]. Local harness only: --allow-local-test-endpoint.",
    );
  // New credentials/keys are displayed once to the operator. Do not redirect this output into logs.
  console.log(JSON.stringify(result, null, 2));
}
main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : "Operator command failed");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
