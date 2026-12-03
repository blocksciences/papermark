import { NextRequest } from "next/server";

import { z } from "zod";

import prisma from "@/lib/prisma";

import { RoomAccessError } from "./errors";
import { questionInRoom } from "./questions";
import { type RoomVisitorContext, visibleAssignments } from "./visitor-access";

type Scope = { id: string; teamId: string };
function mentionsIdentity(
  text: string,
  email: string | null,
  name: string | null,
) {
  if (email && text.toLowerCase().includes(email.toLowerCase())) return true;
  if (name && name.trim().length >= 3) {
    const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(^|\\W)" + escaped + "(\\W|$)", "i").test(text);
  }
  return false;
}
export async function publishQuestionFaq(
  request: NextRequest,
  room: Scope,
  questionId: string,
  userId: string,
) {
  const data = z
    .object({
      editedQuestion: z.string().trim().min(1).max(16000),
      answer: z.string().trim().min(1).max(16000),
      visibilityMode: z
        .enum(["PUBLIC_DATAROOM", "PUBLIC_LINK", "PUBLIC_DOCUMENT"])
        .default("PUBLIC_DATAROOM"),
      linkId: z.string().min(1).nullable().optional(),
      dataroomDocumentId: z.string().min(1).nullable().optional(),
    })
    .strict()
    .parse(await request.json());
  const question = await questionInRoom(room, questionId),
    thread = question.conversations[0],
    answer = [...thread.messages].reverse().find((m) => m.userId);
  if (question.status !== "answered" || !answer)
    throw new RoomAccessError(
      409,
      "Only an answered question can be published.",
    );
  if (
    mentionsIdentity(
      data.editedQuestion + "\n" + data.answer,
      thread.initialView?.viewerEmail ?? null,
      thread.initialView?.viewerName ?? null,
    )
  )
    throw new RoomAccessError(
      400,
      "Remove the asker's email and name from the edited FAQ before publishing.",
    );
  if (data.visibilityMode === "PUBLIC_LINK") {
    if (
      data.dataroomDocumentId ||
      !data.linkId ||
      !(await prisma.link.findFirst({
        where: {
          id: data.linkId,
          dataroomId: room.id,
          teamId: room.teamId,
          linkType: "DATAROOM_LINK",
          deletedAt: null,
        },
      }))
    )
      throw new RoomAccessError(400, "Choose a room link for this FAQ.");
  } else if (data.visibilityMode === "PUBLIC_DOCUMENT") {
    if (
      data.linkId ||
      !data.dataroomDocumentId ||
      !(await prisma.dataroomDocument.findFirst({
        where: {
          id: data.dataroomDocumentId,
          dataroomId: room.id,
          document: { teamId: room.teamId },
        },
      }))
    )
      throw new RoomAccessError(400, "Choose a room document for this FAQ.");
  } else if (data.linkId || data.dataroomDocumentId)
    throw new RoomAccessError(
      400,
      "A room-wide FAQ cannot have a narrower scope.",
    );
  return prisma.dataroomFaqItem.create({
    data: {
      ...data,
      linkId: data.visibilityMode === "PUBLIC_LINK" ? data.linkId : null,
      dataroomDocumentId:
        data.visibilityMode === "PUBLIC_DOCUMENT"
          ? data.dataroomDocumentId
          : null,
      originalQuestion: question.content,
      sourceConversationId: thread.id,
      questionMessageId: thread.messages.find((m) => m.viewerId)?.id,
      answerMessageId: answer.id,
      dataroomId: room.id,
      teamId: room.teamId,
      publishedByUserId: userId,
      isAnonymized: true,
      status: "PUBLISHED",
    },
    select: { id: true, status: true, isAnonymized: true },
  });
}
export async function manageFaq(
  request: NextRequest,
  room: Scope,
  faqId: string,
) {
  if (request.method !== "PATCH")
    throw new RoomAccessError(405, "Unsupported FAQ operation.");
  const data = z
    .object({ status: z.enum(["DRAFT", "ARCHIVED"]) })
    .strict()
    .parse(await request.json());
  const result = await prisma.dataroomFaqItem.updateMany({
    where: { id: faqId, dataroomId: room.id, teamId: room.teamId },
    data,
  });
  if (!result.count)
    throw new RoomAccessError(404, "FAQ not found in this room.");
  return { id: faqId, ...data };
}
export async function visitorFaqs(
  request: NextRequest,
  path: string[],
  context: RoomVisitorContext,
) {
  const selected = request.nextUrl.searchParams.get("documentId");
  const visible = new Set((await visibleAssignments(context)).map((d) => d.id));
  if (selected && !visible.has(selected))
    throw new RoomAccessError(403, "Document view permission required.");
  const where = {
    dataroomId: context.room.id,
    teamId: context.room.teamId,
    status: "PUBLISHED" as const,
    OR: [
      {
        visibilityMode: "PUBLIC_DATAROOM" as const,
        linkId: null,
        dataroomDocumentId: null,
      },
      {
        visibilityMode: "PUBLIC_LINK" as const,
        linkId: context.link.id,
        dataroomDocumentId: null,
      },
      ...(selected
        ? [
            {
              visibilityMode: "PUBLIC_DOCUMENT" as const,
              dataroomDocumentId: selected,
              linkId: null,
            },
          ]
        : []),
    ],
  };
  const safe = (f: {
    editedQuestion: string;
    answer: string;
    sourceConversation: {
      initialView: {
        viewerEmail: string | null;
        viewerName: string | null;
      } | null;
    } | null;
  }) =>
    !mentionsIdentity(
      f.editedQuestion + "\n" + f.answer,
      f.sourceConversation?.initialView?.viewerEmail ?? null,
      f.sourceConversation?.initialView?.viewerName ?? null,
    );
  if (!path.length && request.method === "GET") {
    const items = await prisma.dataroomFaqItem.findMany({
      where,
      include: {
        sourceConversation: {
          select: {
            initialView: { select: { viewerEmail: true, viewerName: true } },
          },
        },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return {
      faqs: items
        .filter(safe)
        .map((f) => ({ id: f.id, question: f.editedQuestion })),
    };
  }
  if (path.length === 2 && path[1] === "view" && request.method === "POST") {
    z.object({})
      .strict()
      .parse(await request.json());
    return prisma.$transaction(
      async (tx) => {
        const item = await tx.dataroomFaqItem.findFirst({
          where: { ...where, id: path[0] },
          include: {
            sourceConversation: {
              select: {
                initialView: {
                  select: { viewerEmail: true, viewerName: true },
                },
              },
            },
          },
        });
        if (!item || !safe(item))
          throw new RoomAccessError(
            404,
            "Published FAQ not found in this scope.",
          );
        await tx.dataroomFaqItem.update({
          where: { id: item.id },
          data: { viewCount: { increment: 1 } },
        });
        return {
          id: item.id,
          question: item.editedQuestion,
          answer: item.answer,
        };
      },
      { isolationLevel: "Serializable" },
    );
  }
  throw new RoomAccessError(405, "Unsupported FAQ operation.");
}
