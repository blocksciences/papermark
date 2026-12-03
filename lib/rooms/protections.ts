import type { DataroomSession } from "@/lib/auth/dataroom-auth";
import prisma from "@/lib/prisma";

import { RoomAccessError } from "./errors";
import { captureAgreement } from "./integration/events";

export async function protectionLink(linkId: string) {
  return prisma.link.findUnique({
    where: { id: linkId },
    include: { dataroom: true, agreement: true },
  });
}
export async function assertRoomAvailable(linkId: string) {
  const link = await prisma.link.findUnique({
    where: { id: linkId },
    select: { linkType: true, dataroom: { select: { archivedAt: true } } },
  });
  if (link?.linkType === "DATAROOM_LINK" && link.dataroom?.archivedAt)
    throw new RoomAccessError(404, "This room is no longer available.");
}
export async function usesRoomAgreement(linkId: string) {
  const link = await protectionLink(linkId);
  return !!(
    link?.linkType === "DATAROOM_LINK" &&
    link.audienceType === "GENERAL" &&
    link.enableAgreement
  );
}
export async function roomAgreement(linkId: string, email: string) {
  const link = await protectionLink(linkId);
  if (!link?.enableAgreement) return null;
  const agreement = link.agreement;
  if (
    !agreement ||
    agreement.deletedAt ||
    agreement.teamId !== link.teamId ||
    agreement.signingProvider !== "LEGACY" ||
    !["TEXT", "LINK"].includes(agreement.contentType)
  )
    throw new RoomAccessError(403, "The required agreement is not available.");
  if (agreement.contentType === "LINK") {
    try {
      if (!["http:", "https:"].includes(new URL(agreement.content).protocol))
        throw new Error("Invalid protocol");
    } catch {
      throw new RoomAccessError(403, "The required agreement link is invalid.");
    }
  }
  const response = await prisma.agreementResponse.findFirst({
    where: {
      agreementId: agreement.id,
      linkId,
      signerEmail: email.toLowerCase(),
      signingStatus: "COMPLETED",
      signedAt: { not: null },
      view: { linkId, verified: true, viewerEmail: email.toLowerCase() },
    },
    select: { id: true },
  });
  return { agreement, response };
}
export async function assertRoomAgreement(linkId: string, email: string) {
  const state = await roomAgreement(linkId, email);
  if (state && !state.response)
    throw new RoomAccessError(
      428,
      "Accept the room agreement before opening content.",
    );
}
export async function acceptRoomAgreement(
  linkId: string,
  session: DataroomSession,
  agreementId: string,
  signerName: string,
) {
  const view = await prisma.view.findFirst({
    where: { id: session.viewId, linkId, verified: true },
    select: {
      viewerEmail: true,
      viewerId: true,
      dataroomId: true,
      teamId: true,
    },
  });
  if (!session.verified || !view?.viewerEmail)
    throw new RoomAccessError(401, "Email verification required.");
  const state = await roomAgreement(linkId, view.viewerEmail);
  if (!state || state.agreement.id !== agreementId)
    throw new RoomAccessError(
      409,
      "The room agreement changed. Reload it before accepting.",
    );
  if (state.response) return state.response;
  if (state.agreement.requireName && !signerName.trim())
    throw new RoomAccessError(400, "Signer name is required.");
  return prisma.$transaction(
    async (tx) => {
      // A View can have only one agreement response. Keep older acceptances intact when terms change.
      const prior = await tx.agreementResponse.findUnique({
        where: { viewId: session.viewId },
        select: { id: true },
      });
      let viewId = session.viewId;
      if (prior) {
        const evidence = await tx.view.create({
          data: {
            linkId,
            teamId: view.teamId,
            dataroomId: view.dataroomId,
            viewerEmail: view.viewerEmail,
            viewerId: view.viewerId,
            verified: true,
            viewType: "DATAROOM_VIEW",
          },
          select: { id: true },
        });
        viewId = evidence.id;
      }
      const now = new Date();
      const response = await tx.agreementResponse.create({
        data: {
          agreementId,
          linkId,
          viewId,
          signerEmail: view.viewerEmail,
          signerName: signerName.trim() || null,
          signingStatus: "COMPLETED",
          signedAt: now,
          completedAt: now,
        },
        select: { id: true },
      });
      await captureAgreement(tx, response.id);
      return response;
    },
    { isolationLevel: "Serializable" },
  );
}
