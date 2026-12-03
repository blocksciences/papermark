import { waitUntil } from "@vercel/functions";
import { createHash } from "crypto";

import { resolveRecipients } from "@/lib/notifications/resolve-recipients";
import prisma from "@/lib/prisma";
import { redis } from "@/lib/redis";

import { sendRoomNotification } from "./mail";

export type RoomEvent = {
  linkId: string;
  type: "DATAROOM_VIEW" | "DOCUMENT_VIEW" | "BLOCKED_ACCESS";
  email: string;
  documentId?: string;
};
export function queueRoomEvent(event: RoomEvent) {
  // Do not await provider/network work in the visitor request; log failures without changing its response.
  waitUntil(
    deliverRoomEvent(event).catch((error) =>
      console.error(
        "Room notification failed:",
        error instanceof Error ? error.message : "Delivery failed",
      ),
    ),
  );
}
export async function deliverRoomEvent(event: RoomEvent) {
  const link = await prisma.link.findUnique({
    where: { id: event.linkId },
    include: { dataroom: true },
  });
  if (
    !link?.enableNotification ||
    link.linkType !== "DATAROOM_LINK" ||
    !link.dataroom ||
    link.dataroom.archivedAt ||
    !link.teamId
  )
    return;
  const document = event.documentId
    ? await prisma.document.findFirst({
        where: {
          id: event.documentId,
          teamId: link.teamId,
          datarooms: { some: { dataroomId: link.dataroomId! } },
        },
        select: { name: true, ownerId: true },
      })
    : null;
  const recipients = await resolveRecipients({
    teamId: link.teamId,
    notificationType: event.type,
    linkOwnerId: link.ownerId,
    documentOwnerId: document?.ownerId,
  });
  const active = await prisma.userTeam.findMany({
    where: { teamId: link.teamId, status: "ACTIVE", blockedAt: null },
    select: { userId: true },
  });
  const members = new Set(active.map((row) => row.userId));
  const time = new Date().toISOString();
  for (const recipient of recipients.filter((r) => members.has(r.userId))) {
    const key =
      "room-notice:" +
      createHash("sha256")
        .update(
          JSON.stringify([
            event.linkId,
            event.type,
            event.email.toLowerCase(),
            event.documentId ?? "",
            recipient.userId,
          ]),
        )
        .digest("hex");
    // One event per link/viewer/type/document/recipient per minute, including failed delivery attempts.
    if (!(await redis.set(key, "1", { nx: true, ex: 60 }))) continue;
    try {
      const delivery = await sendRoomNotification({
        to: recipient.email,
        room: link.dataroom.name,
        email: event.email,
        type: event.type,
        document: document?.name,
        time,
        linkId: event.linkId,
      });
      console.info(
        "ROOM_NOTIFICATION " +
          JSON.stringify({
            ...event,
            recipient: recipient.email,
            time,
            ...delivery,
          }),
      );
    } catch (error) {
      console.error(
        "Room notification failed:",
        JSON.stringify({
          ...event,
          recipient: recipient.email,
          error: error instanceof Error ? error.message : "Delivery failed",
        }),
      );
    }
  }
}
