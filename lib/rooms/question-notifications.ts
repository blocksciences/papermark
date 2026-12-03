import { waitUntil } from "@vercel/functions";
import { createHash } from "crypto";

import { resolveRecipients } from "@/lib/notifications/resolve-recipients";
import prisma from "@/lib/prisma";
import { redis } from "@/lib/redis";

import { roomReplyAllowed } from "./access";
import { sendRoomNotification } from "./mail";

type Event = {
  questionId: string;
  conversationId: string;
  messageId: string;
  kind: "question" | "answer";
};
export function queueConversationEvent(event: Event) {
  waitUntil(
    deliverConversationEvent(event).catch((e) =>
      console.error(
        "Room conversation notification failed:",
        e instanceof Error ? e.message : "Delivery failed",
      ),
    ),
  );
}
export async function deliverConversationEvent(event: Event) {
  const thread = await prisma.conversation.findFirst({
    where: {
      id: event.conversationId,
      questionId: event.questionId,
      origin: "visitor",
      visibilityMode: "PRIVATE",
    },
    include: {
      initialView: true,
      link: { include: { dataroom: true } },
      dataroomDocument: {
        include: {
          document: { select: { id: true, name: true, ownerId: true } },
        },
      },
      participants: true,
    },
  });
  const link = thread?.link;
  if (
    !thread?.initialView?.verified ||
    !link?.enableNotification ||
    !link.dataroom ||
    link.dataroom.archivedAt ||
    !link.teamId ||
    link.teamId !== thread.teamId ||
    thread.dataroomId !== link.dataroomId ||
    !thread.initialView.viewerEmail
  )
    return;
  const message = await prisma.message.findFirst({
    where: {
      id: event.messageId,
      conversationId: thread.id,
      isInternalNote: false,
    },
  });
  if (
    !message ||
    (event.kind === "question" ? !message.viewerId : !message.userId)
  )
    return;
  const owner = thread.participants.find(
    (p) => p.viewerId && p.role === "OWNER",
  );
  if (!owner?.viewerId) return;
  const email = thread.initialView.viewerEmail.toLowerCase();
  let recipients: { key: string; email: string }[] = [];
  if (event.kind === "question") {
    const selected = await resolveRecipients({
      teamId: link.teamId,
      notificationType: "CONVERSATION_MESSAGE",
      linkOwnerId: link.ownerId,
      documentOwnerId: thread.dataroomDocument?.document.ownerId,
    });
    const active = await prisma.userTeam.findMany({
      where: { teamId: link.teamId, status: "ACTIVE", blockedAt: null },
      select: { userId: true, role: true },
    });
    const scoped = await prisma.userDataroom.findMany({
      where: { teamId: link.teamId, dataroomId: thread.dataroomId },
      select: { userId: true },
    });
    const ids = new Set(
      active
        .filter(
          (m) =>
            m.role !== "DATAROOM_MEMBER" ||
            scoped.some((g) => g.userId === m.userId),
        )
        .map((m) => m.userId),
    );
    recipients = selected
      .filter((r) => ids.has(r.userId))
      .map((r) => ({ key: "user:" + r.userId, email: r.email }));
  } else {
    if (
      !owner.receiveNotifications ||
      (!thread.dataroomDocumentId && thread.documentVersionNumber !== null) ||
      !(await roomReplyAllowed(
        link.id,
        email,
        thread.dataroomDocument?.document.id,
      ))
    )
      return;
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (
      user &&
      (
        await prisma.notificationPreference.findUnique({
          where: {
            userId_teamId_type: {
              userId: user.id,
              teamId: link.teamId,
              type: "CONVERSATION_MESSAGE",
            },
          },
          select: { frequency: true },
        })
      )?.frequency === "NEVER"
    )
      return;
    recipients = [{ key: "viewer:" + owner.viewerId, email }];
  }
  for (const recipient of recipients) {
    const key =
      "room-thread-notice:" +
      createHash("sha256")
        .update(JSON.stringify([thread.id, event.kind, recipient.key]))
        .digest("hex");
    if (!(await redis.set(key, "1", { nx: true, ex: 60 }))) continue;
    try {
      const delivery = await sendRoomNotification({
        to: recipient.email,
        room: link.dataroom.name,
        email,
        type: "CONVERSATION_MESSAGE",
        heading:
          event.kind === "question" ? "New question" : "Question answered",
        document: thread.dataroomDocument?.document.name,
        time: message.createdAt.toISOString(),
        linkId: link.id,
        ...(event.kind === "question" && {
          managementRoomId: thread.dataroomId,
        }),
        idempotencyKey: "room-thread:" + message.id + ":" + recipient.key,
      });
      console.info(
        "ROOM_CONVERSATION_NOTIFICATION " +
          JSON.stringify({
            kind: event.kind,
            questionId: event.questionId,
            conversationId: thread.id,
            eventMessageId: message.id,
            linkId: link.id,
            recipient: recipient.email,
            notificationType: "CONVERSATION_MESSAGE",
            ...delivery,
          }),
      );
    } catch (e) {
      console.error(
        "Room conversation notification failed:",
        JSON.stringify({
          questionId: event.questionId,
          recipient: recipient.email,
          error: e instanceof Error ? e.message : "Delivery failed",
        }),
      );
    }
  }
}
