import { Prisma } from "@prisma/client";
import { randomUUID } from "crypto";

import { digest } from "./security";
import { assertBinding, bindingInclude, integrationTransaction } from "./state";

type Tx = Prisma.TransactionClient;
async function context(tx: Tx, roomId: string | null, linkId: string | null) {
  if (!roomId || !linkId) return null;
  const binding = await tx.roomIntegrationBinding.findUnique({
    where: { roomId },
    include: bindingInclude,
  });
  if (!binding) return null;
  assertBinding(binding);
  const link = await tx.link.findFirst({
    where: {
      id: linkId,
      dataroomId: roomId,
      teamId: binding.teamId,
      linkType: "DATAROOM_LINK",
    },
  });
  if (!link) throw Error("Integration source ownership mismatch");
  return binding;
}
type EventType =
  | "room.first_visit"
  | "agreement.completed"
  | "document.downloaded"
  | "question.asked";
async function insert(
  tx: Tx,
  b: NonNullable<Awaited<ReturnType<typeof context>>>,
  eventType: EventType,
  sourceKey: string,
  occurredAt: Date,
  data: Record<string, unknown>,
) {
  const id = "evt_" + randomUUID();
  const payload = JSON.stringify({
    id,
    idempotencyKey: id,
    type: eventType,
    occurredAt: occurredAt.toISOString(),
    partition: b.partitionId,
    bindingId: b.id,
    roomId: b.roomId,
    externalReference: b.externalReference,
    issuanceId: b.issuanceId,
    data,
  });
  await tx.roomIntegrationEvent.createMany({
    data: [
      {
        id,
        bindingId: b.id,
        eventType,
        sourceKey,
        occurredAt,
        payload,
        payloadHash: digest(payload),
      },
    ],
    skipDuplicates: true,
  });
}
export async function captureViewEvent(tx: Tx, viewId: string) {
  const v = await tx.view.findUniqueOrThrow({ where: { id: viewId } }),
    b = await context(tx, v.dataroomId, v.linkId);
  if (!b || !v.verified || !v.viewerEmail) return;
  if (v.teamId && v.teamId !== b.teamId)
    throw Error("Integration view ownership mismatch");
  const email = v.viewerEmail.toLowerCase();
  if (v.viewType === "DATAROOM_VIEW") {
    const invited = await tx.viewerInvitation.findFirst({
      where: {
        status: "SENT",
        viewer: { teamId: b.teamId, email },
        link: { dataroomId: b.roomId, teamId: b.teamId },
      },
    });
    const ledger = await tx.roomIntegrationInvite.findFirst({
      where: { bindingId: b.id, normalizedEmail: email, state: "SENT" },
    });
    if (!invited && !ledger) return;
    await insert(tx, b, "room.first_visit", email, v.viewedAt, {
      viewerId: v.viewerId,
      email,
      viewId: v.id,
      linkId: v.linkId,
      viewedAt: v.viewedAt.toISOString(),
    });
  } else if (v.downloadedAt && v.documentId) {
    if (
      !(await tx.dataroomDocument.findFirst({
        where: {
          dataroomId: b.roomId,
          documentId: v.documentId,
          document: { teamId: b.teamId },
        },
      }))
    )
      throw Error("Integration download ownership mismatch");
    await insert(
      tx,
      b,
      "document.downloaded",
      v.id + ":" + v.downloadedAt.toISOString(),
      v.downloadedAt,
      {
        viewerId: v.viewerId,
        email,
        viewId: v.id,
        sessionViewId: v.dataroomViewId,
        linkId: v.linkId,
        documentId: v.documentId,
        downloadedAt: v.downloadedAt.toISOString(),
        downloadType: v.downloadType,
      },
    );
  }
}
export async function createAuditedView(args: {
  data: Prisma.ViewCreateArgs["data"];
}) {
  return integrationTransaction(async (tx) => {
    const v = await tx.view.create(args);
    await captureViewEvent(tx, v.id);
    return v;
  });
}
export async function markAuditedDownload(viewId: string) {
  return integrationTransaction(async (tx) => {
    const v = await tx.view.update({
      where: { id: viewId },
      data: { downloadedAt: new Date() },
    });
    await captureViewEvent(tx, v.id);
    return v;
  });
}
export async function captureAgreement(tx: Tx, responseId: string) {
  const r = await tx.agreementResponse.findUniqueOrThrow({
      where: { id: responseId },
      include: { view: true },
    }),
    v = r.view;
  if (
    !v ||
    !v.verified ||
    !v.viewerEmail ||
    !r.completedAt ||
    r.signingStatus !== "COMPLETED"
  )
    return;
  const b = await context(tx, v.dataroomId, r.linkId);
  if (!b) return;
  if (
    r.linkId !== v.linkId ||
    (v.teamId && v.teamId !== b.teamId) ||
    r.signerEmail?.toLowerCase() !== v.viewerEmail.toLowerCase()
  )
    throw Error("Integration agreement identity mismatch");
  if (
    !(await tx.agreement.findFirst({
      where: { id: r.agreementId, teamId: b.teamId },
    }))
  )
    throw Error("Integration agreement ownership mismatch");
  await insert(tx, b, "agreement.completed", r.id, r.completedAt, {
    viewerId: v.viewerId,
    email: v.viewerEmail.toLowerCase(),
    agreementId: r.agreementId,
    agreementResponseId: r.id,
    viewId: v.id,
    linkId: r.linkId,
    completedAt: r.completedAt.toISOString(),
  });
}
export async function captureQuestion(tx: Tx, questionId: string) {
  const q = await tx.dataroomQuestion.findUniqueOrThrow({
    where: { id: questionId },
    select: { id: true, teamId: true, dataroomId: true, createdAt: true },
  });
  const c = await tx.conversation.findFirst({
    where: { questionId, origin: "visitor", visibilityMode: "PRIVATE" },
    select: {
      id: true,
      linkId: true,
      dataroomId: true,
      teamId: true,
      initialView: true,
      dataroomDocumentId: true,
      documentPageNumber: true,
    },
  });
  if (!c?.initialView?.verified || !c.initialView.viewerEmail) return;
  const b = await context(tx, c.dataroomId, c.linkId);
  if (!b) return;
  if (
    q.teamId !== b.teamId ||
    q.dataroomId !== b.roomId ||
    c.teamId !== b.teamId ||
    c.initialView.linkId !== c.linkId ||
    c.initialView.dataroomId !== b.roomId
  )
    throw Error("Integration question ownership mismatch");
  await insert(tx, b, "question.asked", q.id, q.createdAt, {
    viewerId: c.initialView.viewerId,
    email: c.initialView.viewerEmail.toLowerCase(),
    questionId: q.id,
    conversationId: c.id,
    initialViewId: c.initialView.id,
    linkId: c.linkId,
    dataroomDocumentId: c.dataroomDocumentId,
    pageNumber: c.documentPageNumber,
    createdAt: q.createdAt.toISOString(),
  });
}
