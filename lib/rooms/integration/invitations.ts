import { randomUUID } from "crypto";
import { z } from "zod";

import prisma from "@/lib/prisma";

import { finalizeRoomInvitation } from "../access-management";
import { sendRoomInvitation, verifiedRoomSender } from "../mail";
import { IntegrationError, digest, equal, missing } from "./security";
import { Binding, IntegrationIdentity, integrationTransaction } from "./state";

const sendInput = z
  .object({
    invitationId: z.string(),
    email: z.string().email(),
    roomName: z.string(),
    linkId: z.string(),
    frozenDelivery: z
      .object({ from: z.string(), url: z.string(), subject: z.string() })
      .strict(),
  })
  .strict();
const recipient = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    groupId: z.string().min(1).max(200).optional(),
  })
  .strict();
async function inviteOne(b: Binding, who: IntegrationIdentity, raw: unknown) {
  const data = recipient.parse(raw),
    email = data.email,
    groupId = data.groupId ?? b.defaultGroupId;
  if (!groupId)
    throw new IntegrationError(
      409,
      "group_required",
      "Choose an existing room group.",
    );
  if (
    !(await prisma.viewerGroup.findFirst({
      where: { id: groupId, dataroomId: b.roomId, teamId: b.teamId },
    }))
  )
    throw missing();
  const scopeHash = digest(groupId),
    sender = await verifiedRoomSender(),
    lease = randomUUID(),
    now = new Date();
  const operation = await integrationTransaction(async (tx) => {
    let row = await tx.roomIntegrationInvite.findUnique({
      where: {
        bindingId_normalizedEmail: { bindingId: b.id, normalizedEmail: email },
      },
    });
    if (row && !equal(row.scopeHash, scopeHash))
      throw new IntegrationError(
        409,
        "invitation_conflict",
        "The invitation scope differs.",
      );
    if (row?.state === "SENT") return { row, send: false, done: true };
    if (
      row &&
      ((row.leaseUntil && row.leaseUntil > now) ||
        !row.invitationId ||
        (row.attemptCount > 0 &&
          (!row.idempotencyValidUntil || row.idempotencyValidUntil <= now)))
    )
      return { row, send: false, done: false };
    if (!row) {
      const viewer = await tx.viewer.upsert({
        where: { teamId_email: { teamId: b.teamId, email } },
        create: { teamId: b.teamId, email },
        update: {},
      });
      const existing = await tx.viewerInvitation.findFirst({
        where: { linkId: b.primaryLinkId, viewerId: viewer.id, status: "SENT" },
        orderBy: { createdAt: "asc" },
      });
      if (existing && existing.groupId !== groupId)
        throw new IntegrationError(
          409,
          "invitation_conflict",
          "The invitation scope differs.",
        );
      const invitation =
        existing ??
        (await tx.viewerInvitation.create({
          data: {
            viewerId: viewer.id,
            linkId: b.primaryLinkId,
            groupId,
            invitedBy: "integration:" + who.id,
            status: "FAILED",
          },
        }));
      const frozen = {
        invitationId: invitation.id,
        email,
        roomName: b.room.name,
        linkId: b.primaryLinkId,
        frozenDelivery: {
          from: sender.from,
          url: new URL(
            "/view/rooms/" + encodeURIComponent(b.primaryLinkId),
            process.env.NEXT_PUBLIC_BASE_URL,
          ).toString(),
          subject: "Invitation to " + b.room.name,
        },
      };
      row = await tx.roomIntegrationInvite.create({
        data: {
          bindingId: b.id,
          normalizedEmail: email,
          credentialId: who.id,
          groupId,
          scopeHash,
          invitationId: invitation.id,
          providerIdempotencyKey: "room-invitation:" + invitation.id,
          frozenSendInput: frozen,
          state: existing ? "SENT" : "PENDING",
          adoptedExisting: !!existing,
        },
      });
      if (existing) return { row, send: false, done: true };
    }
    const current = await tx.link.findFirst({
      where: {
        id: b.primaryLinkId,
        dataroomId: b.roomId,
        teamId: b.teamId,
        isArchived: false,
        deletedAt: null,
        dataroom: { archivedAt: null, isFrozen: false },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    });
    if (!current)
      throw new IntegrationError(
        409,
        "room_unavailable",
        "Room is unavailable.",
      );
    row = await tx.roomIntegrationInvite.update({
      where: { id: row.id },
      data: {
        state: "SENDING",
        leaseToken: lease,
        leaseUntil: new Date(now.getTime() + 45000),
        attemptCount: { increment: 1 },
        lastAttemptAt: now,
        idempotencyValidUntil:
          row.idempotencyValidUntil ?? new Date(now.getTime() + 23 * 3600000),
      },
    });
    return { row, send: true, done: false };
  });
  if (!operation.send)
    return {
      email,
      status: operation.done ? "already_invited" : "reconciliation_required",
      invitationId: operation.row.invitationId,
      messageId: operation.row.providerMessageId,
    };
  try {
    const input = sendInput.parse(operation.row.frozenSendInput),
      delivery = await sendRoomInvitation(input);
    await integrationTransaction(async (tx) => {
      const locked = await tx.roomIntegrationInvite.findFirst({
        where: { id: operation.row.id, leaseToken: lease, state: "SENDING" },
      });
      if (!locked || !locked.invitationId) throw Error("Lease lost");
      const invitation = await tx.viewerInvitation.findUniqueOrThrow({
        where: { id: locked.invitationId },
      });
      if (
        invitation.groupId !== groupId ||
        invitation.linkId !== b.primaryLinkId
      )
        throw Error("Invitation scope changed");
      await finalizeRoomInvitation(tx, invitation.id);
      await tx.roomIntegrationInvite.update({
        where: { id: locked.id },
        data: {
          state: "SENT",
          providerMessageId: delivery.messageId,
          leaseToken: null,
          leaseUntil: null,
          lastErrorCode: null,
        },
      });
    });
    return {
      email,
      status: "sent",
      invitationId: operation.row.invitationId,
      messageId: delivery.messageId,
    };
  } catch {
    // A provider might have accepted a request even when the client saw a failure.
    await prisma.roomIntegrationInvite.updateMany({
      where: { id: operation.row.id, leaseToken: lease },
      data: {
        state: "AMBIGUOUS",
        leaseToken: null,
        leaseUntil: null,
        lastErrorCode: "delivery_unconfirmed",
      },
    });
    return {
      email,
      status: "failed",
      code: "delivery_failed",
      retryable: true,
    };
  }
}
export async function inviteInvestors(
  b: Binding,
  who: IntegrationIdentity,
  body: unknown,
) {
  if (
    b.room.archivedAt ||
    b.room.isFrozen ||
    b.primaryLink.isArchived ||
    b.primaryLink.deletedAt ||
    (b.primaryLink.expiresAt && b.primaryLink.expiresAt <= new Date())
  )
    throw new IntegrationError(409, "room_unavailable", "Room is unavailable.");
  const envelope = z
      .object({ recipients: z.array(z.unknown()).min(1).max(100) })
      .strict()
      .parse(body),
    results: Record<string, unknown>[] = [],
    seen = new Set<string>();
  for (const raw of envelope.recipients) {
    const email =
      typeof raw === "object" &&
      raw &&
      "email" in raw &&
      typeof raw.email === "string"
        ? raw.email.trim().toLowerCase()
        : null;
    if (email && seen.has(email)) continue;
    if (email) seen.add(email);
    try {
      results.push(await inviteOne(b, who, raw));
    } catch (e) {
      results.push({
        email,
        status: "failed",
        code:
          e instanceof IntegrationError
            ? e.code
            : e instanceof z.ZodError
              ? "invalid_request"
              : "temporarily_unavailable",
        retryable: !(e instanceof IntegrationError || e instanceof z.ZodError),
      });
    }
  }
  return { results };
}
export async function invitationRoster(b: Binding) {
  const [core, ledger, views, agreements] = await Promise.all([
    prisma.viewerInvitation.findMany({
      where: {
        link: { dataroomId: b.roomId, teamId: b.teamId },
        viewer: { teamId: b.teamId },
      },
      include: { viewer: { select: { email: true } } },
    }),
    prisma.roomIntegrationInvite.findMany({ where: { bindingId: b.id } }),
    prisma.view.findMany({
      where: {
        dataroomId: b.roomId,
        link: { dataroomId: b.roomId, teamId: b.teamId },
        verified: true,
        isArchived: false,
        viewType: "DATAROOM_VIEW",
        OR: [{ teamId: b.teamId }, { teamId: null }],
      },
      orderBy: { viewedAt: "asc" },
    }),
    prisma.agreementResponse.findMany({
      where: {
        agreement: { teamId: b.teamId },
        signingStatus: "COMPLETED",
        completedAt: { not: null },
        view: {
          verified: true,
          dataroomId: b.roomId,
          link: { dataroomId: b.roomId, teamId: b.teamId },
        },
      },
      select: {
        id: true,
        linkId: true,
        agreementId: true,
        signerEmail: true,
        completedAt: true,
        view: { select: { viewerEmail: true, linkId: true } },
      },
    }),
  ]);
  return {
    investors: [
      ...new Set([
        ...core.map((i) => i.viewer.email),
        ...ledger.map((i) => i.normalizedEmail),
      ]),
    ]
      .sort()
      .map((email) => ({
        email,
        invitations: core
          .filter((i) => i.viewer.email === email)
          .map((i) => ({
            id: i.id,
            linkId: i.linkId,
            groupId: i.groupId,
            state: i.status,
          })),
        integrationInvitations: ledger
          .filter((i) => i.normalizedEmail === email)
          .map((i) => ({
            id: i.id,
            invitationId: i.invitationId,
            state: i.state,
            messageId: i.providerMessageId,
            adoptedExisting: i.adoptedExisting,
            invitationPresent: !!i.invitationId,
            lastErrorCode: i.lastErrorCode,
          })),
        firstVerifiedEntryAt:
          views.find((v) => v.viewerEmail?.toLowerCase() === email)?.viewedAt ??
          null,
        agreements: agreements
          .filter(
            (r) =>
              r.signerEmail?.toLowerCase() === email &&
              r.view?.viewerEmail?.toLowerCase() === email &&
              r.linkId === r.view?.linkId,
          )
          .map(({ view, ...r }) => r),
      })),
  };
}
