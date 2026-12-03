import { randomUUID } from "crypto";

import prisma from "@/lib/prisma";

import {
  digest,
  equal,
  openSecret,
  postWebhook,
  signWebhook,
} from "./security";
import { assertBinding, bindingInclude, integrationTransaction } from "./state";

const schedule = [0, 60000, 300000, 1800000, 7200000, 28800000, 86400000];
async function claim() {
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const candidates = await tx.$queryRaw<{ id: string }[]>`
      SELECT e.id FROM "RoomIntegrationEvent" e
      JOIN "RoomIntegrationBinding" b ON b.id=e."bindingId"
      JOIN "RoomIntegrationPartition" p ON p.id=b."partitionId" AND p."teamId"=b."teamId"
      WHERE e.state IN ('PENDING','PROCESSING') AND e."nextAttemptAt"<=${now}
        AND (e."leaseUntil" IS NULL OR e."leaseUntil"<=${now})
        AND p.enabled AND p."webhookUrl" IS NOT NULL AND p."webhookSecretCiphertext" IS NOT NULL
      ORDER BY e."nextAttemptAt",e.id LIMIT 1 FOR UPDATE OF e SKIP LOCKED`;
    if (!candidates.length) return null;
    const event = await tx.roomIntegrationEvent.findUniqueOrThrow({
      where: { id: candidates[0].id },
      include: { binding: { include: bindingInclude } },
    });
    if (!event) return null;
    await tx.roomIntegrationDeliveryAttempt.updateMany({
      where: { eventId: event.id, outcome: "STARTED", finishedAt: null },
      data: {
        outcome: "INTERRUPTED",
        finishedAt: now,
        errorCode: "lease_expired",
      },
    });
    const cycle = await tx.roomIntegrationDeliveryAttempt.count({
      where: { eventId: event.id, startedAt: { gte: event.firstEligibleAt } },
    });
    if (cycle >= schedule.length) {
      await tx.roomIntegrationEvent.update({
        where: { id: event.id },
        data: {
          state: "FAILED",
          leaseToken: null,
          leaseUntil: null,
          lastErrorCode: "retry_exhausted",
        },
      });
      return { exhausted: event.id };
    }
    const token = randomUUID(),
      attemptNumber = event.attemptCount + 1;
    let origin = "[invalid]";
    try {
      origin = new URL(event.binding.partition.webhookUrl!).origin;
    } catch {}
    const attempt = await tx.roomIntegrationDeliveryAttempt.create({
      data: {
        eventId: event.id,
        attemptNumber,
        startedAt: now,
        webhookKeyVersion: event.binding.partition.webhookKeyVersion,
        endpointOrigin: origin,
      },
    });
    await tx.roomIntegrationEvent.update({
      where: { id: event.id },
      data: {
        state: "PROCESSING",
        attemptCount: attemptNumber,
        leaseToken: token,
        leaseUntil: new Date(now.getTime() + 45000),
      },
    });
    return { event, attempt, token, cycle };
  });
}
export async function runIntegrationWorker(
  options: { allowLocalTestEndpoint?: boolean; max?: number } = {},
) {
  const results: Record<string, unknown>[] = [];
  for (let i = 0; i < (options.max ?? 20); i++) {
    const job = await claim();
    if (!job) break;
    if ("exhausted" in job) {
      results.push(job);
      continue;
    }
    const { event, attempt, token, cycle } = job,
      start = Date.now(),
      partition = event.binding.partition;
    let status: number | null = null,
      errorCode: string | null = null;
    try {
      assertBinding(event.binding);
      const data = JSON.parse(event.payload);
      if (
        !equal(event.payloadHash, digest(event.payload)) ||
        data.id !== event.id ||
        data.idempotencyKey !== event.id ||
        data.partition !== event.binding.partitionId ||
        data.bindingId !== event.bindingId ||
        data.roomId !== event.binding.roomId ||
        data.type !== event.eventType
      )
        throw Error("payload_refused");
      const secret = openSecret(
          partition.id,
          partition.webhookKeyVersion,
          partition.webhookSecretCiphertext!,
        ),
        timestamp = String(Math.floor(Date.now() / 1000));
      status = await postWebhook(
        partition.webhookUrl!,
        event.payload,
        {
          "Data-Room-Event-Id": event.id,
          "Data-Room-Timestamp": timestamp,
          "Data-Room-Key-Id": String(partition.webhookKeyVersion),
          "Data-Room-Signature": signWebhook(secret, timestamp, event.payload),
        },
        !!options.allowLocalTestEndpoint,
      );
      if (status < 200 || status >= 300) errorCode = "http_error";
    } catch (e) {
      errorCode =
        e instanceof Error &&
        [
          "timeout",
          "destination_refused",
          "payload_refused",
          "response_too_large",
        ].includes(e.message)
          ? e.message
          : "network_error";
    }
    const success = !errorCode,
      exhausted = cycle + 1 >= schedule.length,
      now = new Date();
    await integrationTransaction(async (tx) => {
      const owned = await tx.roomIntegrationEvent.findFirst({
        where: { id: event.id, leaseToken: token, state: "PROCESSING" },
      });
      if (!owned) return;
      await tx.roomIntegrationDeliveryAttempt.update({
        where: { id: attempt.id },
        data: {
          outcome: success
            ? "DELIVERED"
            : exhausted
              ? "EXHAUSTED"
              : "RETRYABLE",
          finishedAt: now,
          httpStatus: status,
          errorCode,
          durationMs: Math.max(0, Date.now() - start),
        },
      });
      await tx.roomIntegrationEvent.update({
        where: { id: event.id },
        data: {
          state: success ? "DELIVERED" : exhausted ? "FAILED" : "PENDING",
          leaseToken: null,
          leaseUntil: null,
          deliveredAt: success ? now : null,
          lastErrorCode: errorCode,
          nextAttemptAt:
            success || exhausted
              ? now
              : new Date(event.firstEligibleAt.getTime() + schedule[cycle + 1]),
        },
      });
    });
    results.push({
      eventId: event.id,
      attempt: attempt.attemptNumber,
      status,
      errorCode,
      result: success ? "delivered" : exhausted ? "failed" : "retry_scheduled",
    });
  }
  return results;
}
export async function replayIntegrationEvent(eventId: string) {
  return integrationTransaction(async (tx) => {
    const event = await tx.roomIntegrationEvent.findUniqueOrThrow({
      where: { id: eventId },
    });
    if (event.state !== "FAILED")
      throw new Error("Only failed events can be replayed");
    if (event.leaseUntil && event.leaseUntil > new Date())
      throw Error("Event delivery is in progress");
    return tx.roomIntegrationEvent.update({
      where: { id: eventId },
      data: {
        state: "PENDING",
        firstEligibleAt: new Date(),
        nextAttemptAt: new Date(),
        leaseToken: null,
        leaseUntil: null,
        deliveredAt: null,
        lastErrorCode: null,
      },
      select: { id: true, state: true },
    });
  });
}
