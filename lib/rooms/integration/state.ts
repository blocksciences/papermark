import { NextRequest } from "next/server";

import { Prisma } from "@prisma/client";
import { randomBytes, randomUUID } from "crypto";

import prisma from "@/lib/prisma";
import { ratelimit } from "@/lib/redis";

import {
  IntegrationError,
  credentialDigest,
  equal,
  missing,
  sealSecret,
  validateEndpoint,
} from "./security";

export async function integrationTransaction<T>(
  action: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  for (let n = 0; ; n++)
    try {
      return await prisma.$transaction(action, {
        isolationLevel: "Serializable",
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        ["P2034", "P2002"].includes(e.code) &&
        n < 4
      ) {
        await new Promise((resolve) =>
          setTimeout(resolve, 10 * (n + 1) + Math.floor(Math.random() * 20)),
        );
        continue;
      }
      throw e;
    }
}
export async function authenticate(request: NextRequest) {
  const match =
    /^Bearer drint\.([a-zA-Z0-9-]{16,64})\.([a-zA-Z0-9_-]{43})$/.exec(
      request.headers.get("authorization") ?? "",
    );
  const row = match
    ? await prisma.roomIntegrationCredential.findUnique({
        where: { id: match[1] },
        include: { partition: true },
      })
    : null;
  const valid =
    !!row && !!match && equal(row.secretHash, credentialDigest(match[2]));
  if (
    !valid ||
    !row ||
    row.revokedAt ||
    (row.expiresAt && row.expiresAt <= new Date()) ||
    !row.partition.enabled
  )
    throw new IntegrationError(
      401,
      "unauthorized",
      "Invalid service credential.",
    );
  if (!(await ratelimit(60, "1 m").limit("room-integration:" + row.id)).success)
    throw new IntegrationError(429, "rate_limited", "Rate limit exceeded.");
  await prisma.roomIntegrationCredential.update({
    where: { id: row.id },
    data: { lastUsedAt: new Date() },
  });
  return row;
}
export type IntegrationIdentity = Awaited<ReturnType<typeof authenticate>>;
export const bindingInclude = {
  room: true,
  primaryLink: true,
  partition: true,
} satisfies Prisma.RoomIntegrationBindingInclude;
export type Binding = Prisma.RoomIntegrationBindingGetPayload<{
  include: typeof bindingInclude;
}>;
export function assertBinding(
  binding: Binding | null,
  partitionId?: string,
): asserts binding is Binding {
  if (
    !binding ||
    (partitionId && binding.partitionId !== partitionId) ||
    binding.teamId !== binding.partition.teamId ||
    binding.room.teamId !== binding.teamId ||
    binding.primaryLink.teamId !== binding.teamId ||
    binding.primaryLink.dataroomId !== binding.roomId ||
    binding.primaryLink.linkType !== "DATAROOM_LINK"
  )
    throw missing();
}
export async function boundRoom(identity: IntegrationIdentity, roomId: string) {
  const value = await prisma.roomIntegrationBinding.findFirst({
    where: {
      roomId,
      partitionId: identity.partitionId,
      teamId: identity.partition.teamId,
    },
    include: bindingInclude,
  });
  assertBinding(value, identity.partitionId);
  return value;
}
export function roomShape(b: Binding, replayed = false) {
  return {
    bindingId: b.id,
    partition: b.partitionId,
    externalReference: b.externalReference,
    issuanceId: b.issuanceId,
    room: {
      id: b.roomId,
      name: b.room.name,
      status: b.room.archivedAt ? "archived" : "active",
      archivedAt: b.room.archivedAt,
    },
    link: {
      id: b.primaryLinkId,
      url: new URL(
        "/view/rooms/" + encodeURIComponent(b.primaryLinkId),
        process.env.NEXT_PUBLIC_BASE_URL,
      ).toString(),
      expiresAt: b.primaryLink.expiresAt,
      emailVerificationRequired: b.primaryLink.emailAuthenticated,
    },
    replayed,
  };
}
// Local-operator functions: never reachable through service credentials or user-session routes.
export async function provisionPartition(
  id: "volantyx" | "neura" | "mintworks",
  teamId: string,
  endpoint?: string,
  allowLocalTestEndpoint = false,
) {
  if (!["volantyx", "neura", "mintworks"].includes(id))
    throw Error("Unknown partition");
  if (endpoint) validateEndpoint(endpoint, allowLocalTestEndpoint);
  const webhookSecret = endpoint ? randomBytes(32).toString("base64url") : null;
  await prisma.roomIntegrationPartition.create({
    data: {
      id,
      teamId,
      webhookUrl: endpoint,
      webhookSecretCiphertext: webhookSecret
        ? sealSecret(id, 1, webhookSecret)
        : null,
    },
  });
  return { partition: id, webhookKeyVersion: 1, webhookSecret };
}
export async function issueCredential(
  partitionId: string,
  label: string,
  expiresAt?: Date,
) {
  if (
    !label.trim() ||
    label.length > 160 ||
    (expiresAt && !(expiresAt > new Date()))
  )
    throw Error("Invalid credential options");
  const id = randomUUID(),
    secret = randomBytes(32).toString("base64url");
  await prisma.roomIntegrationCredential.create({
    data: {
      id,
      partitionId,
      label,
      secretHash: credentialDigest(secret),
      prefixHint: id.slice(0, 8),
      expiresAt,
    },
  });
  return { id, credential: `drint.${id}.${secret}` };
}
export async function rotateWebhook(
  partitionId: string,
  endpoint: string,
  allowLocalTestEndpoint = false,
) {
  validateEndpoint(endpoint, allowLocalTestEndpoint);
  const secret = randomBytes(32).toString("base64url");
  const version = await integrationTransaction(async (tx) => {
    const p = await tx.roomIntegrationPartition.findUniqueOrThrow({
        where: { id: partitionId },
      }),
      v = p.webhookKeyVersion + 1;
    await tx.roomIntegrationPartition.update({
      where: { id: partitionId },
      data: {
        webhookUrl: endpoint,
        webhookKeyVersion: v,
        webhookSecretCiphertext: sealSecret(partitionId, v, secret),
      },
    });
    return v;
  });
  return {
    partition: partitionId,
    webhookKeyVersion: version,
    webhookSecret: secret,
  };
}
