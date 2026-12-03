import { NextRequest } from "next/server";

import { Prisma } from "@prisma/client";
import { z } from "zod";

import prisma from "@/lib/prisma";

import { assertRoomFileAccess } from "./access";
import type {
  PublicRoomQuestion,
  TeamRoomQuestion,
} from "./collaboration-types";
import { RoomAccessError } from "./errors";
import { captureQuestion } from "./integration/events";
import { queueConversationEvent } from "./question-notifications";
import { type RoomVisitorContext, visibleAssignments } from "./visitor-access";

const id = z.string().min(1).max(200),
  text = z.string().trim().min(1).max(16000);
const threadInclude = {
  initialView: true,
  participants: {
    include: {
      user: { select: { id: true, name: true, email: true } },
      viewer: { select: { id: true, email: true } },
    },
    orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
  },
  messages: {
    where: { isInternalNote: false },
    orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
  },
  dataroomDocument: {
    include: { document: { select: { id: true, name: true } } },
  },
} satisfies Prisma.ConversationInclude;
const questionInclude = {
  conversations: {
    where: { origin: "visitor" },
    orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
    include: threadInclude,
  },
} satisfies Prisma.DataroomQuestionInclude;
type Question = Prisma.DataroomQuestionGetPayload<{
  include: typeof questionInclude;
}>;
export type QuestionThread = Question["conversations"][number];
type Scope = { id: string; teamId: string };
async function atomic<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) {
  for (let n = 0; ; n++) {
    try {
      return await prisma.$transaction(fn, { isolationLevel: "Serializable" });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === "P2034" &&
        n < 2
      )
        continue;
      throw e;
    }
  }
}
export async function eligibleQuestionMembers(
  room: Scope,
  tx: Prisma.TransactionClient = prisma,
) {
  const [members, scoped] = await Promise.all([
    tx.userTeam.findMany({
      where: { teamId: room.teamId, status: "ACTIVE", blockedAt: null },
      include: {
        user: {
          select: { id: true, name: true, email: true, createdAt: true },
        },
      },
    }),
    tx.userDataroom.findMany({
      where: { dataroomId: room.id, teamId: room.teamId },
      select: { userId: true },
    }),
  ]);
  const allowed = new Set(scoped.map((m) => m.userId)),
    rank: Record<string, number> = {
      ADMIN: 0,
      MANAGER: 1,
      MEMBER: 2,
      DATAROOM_MEMBER: 3,
    };
  return members
    .filter((m) => m.role !== "DATAROOM_MEMBER" || allowed.has(m.userId))
    .sort(
      (a, b) =>
        rank[a.role] - rank[b.role] ||
        a.user.createdAt.getTime() - b.user.createdAt.getTime() ||
        a.userId.localeCompare(b.userId),
    );
}
function publicQuestion(
  question: Question,
  thread: QuestionThread,
  viewerId: string,
): PublicRoomQuestion {
  return {
    id: question.id,
    content: question.content,
    status: question.status,
    createdAt: question.createdAt.toISOString(),
    document: thread.dataroomDocument
      ? {
          id: thread.dataroomDocument.id,
          name: thread.dataroomDocument.document.name,
          pageNumber: thread.documentPageNumber,
        }
      : null,
    messages: thread.messages
      .filter((m) => m.userId || m.viewerId === viewerId)
      .map((m) => ({
        id: m.id,
        content: m.content,
        by: m.userId ? "team" : "viewer",
        createdAt: m.createdAt.toISOString(),
      })),
    receiveNotifications: !!thread.participants.find(
      (p) => p.viewerId === viewerId && p.role === "OWNER",
    )?.receiveNotifications,
  };
}
function teamQuestion(question: Question): TeamRoomQuestion | null {
  const thread = question.conversations[0];
  if (!thread?.initialView?.verified) return null;
  const internal = thread.participants.filter((p) => p.userId),
    first = internal[0];
  return {
    ...publicQuestion(
      question,
      thread,
      thread.participants.find((p) => p.role === "OWNER" && p.viewerId)
        ?.viewerId ?? "",
    ),
    category: question.category,
    priority: question.priority,
    viewerEmail: thread.initialView.viewerEmail,
    viewerName: thread.initialView.viewerName,
    conversationId: thread.id,
    assignee: first?.user ? { ...first.user, participantId: first.id } : null,
    internalParticipantCount: internal.length,
    assigneeConflict: internal.length > 1,
  };
}
export async function questionInRoom(
  room: Scope,
  questionId: string,
  tx: Prisma.TransactionClient = prisma,
) {
  const question = await tx.dataroomQuestion.findFirst({
    where: {
      id: questionId,
      dataroomId: room.id,
      teamId: room.teamId,
      createdByUserId: null,
    },
    include: questionInclude,
  });
  if (!question?.conversations[0]?.initialView?.verified)
    throw new RoomAccessError(404, "Question not found in this room.");
  return question;
}
export async function visitorQuestions(
  request: NextRequest,
  path: string[],
  context: RoomVisitorContext,
) {
  if (!path.length && request.method === "GET") {
    const allowed = new Set(
      (await visibleAssignments(context)).map((d) => d.id),
    );
    const questions = await prisma.dataroomQuestion.findMany({
      where: {
        dataroomId: context.room.id,
        teamId: context.room.teamId,
        createdByUserId: null,
        conversations: {
          some: {
            origin: "visitor",
            initialView: {
              verified: true,
              viewerEmail: context.email,
              link: { teamId: context.room.teamId },
            },
            participants: {
              some: { viewerId: context.viewer.id, role: "OWNER" },
            },
          },
        },
      },
      include: questionInclude,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    });
    return {
      questions: questions.flatMap((q) => {
        const thread = q.conversations.find(
          (t) =>
            t.initialView?.verified &&
            t.initialView.viewerEmail?.toLowerCase() === context.email &&
            t.participants.some(
              (p) => p.viewerId === context.viewer.id && p.role === "OWNER",
            ),
        );
        if (!thread) return [];
        if (
          thread.dataroomDocumentId &&
          !allowed.has(thread.dataroomDocumentId)
        )
          return [];
        if (!thread.dataroomDocumentId && thread.documentVersionNumber !== null)
          return [];
        return [publicQuestion(q, thread, context.viewer.id)];
      }),
    };
  }
  if (!path.length && request.method === "POST") {
    const data = z
      .object({
        content: text,
        dataroomDocumentId: id.nullable().optional(),
        pageNumber: z.number().int().min(1).optional(),
        receiveNotifications: z.boolean().default(false),
      })
      .strict()
      .parse(await request.json());
    const assignment = data.dataroomDocumentId
      ? await prisma.dataroomDocument.findFirst({
          where: {
            id: data.dataroomDocumentId,
            dataroomId: context.room.id,
            document: { teamId: context.room.teamId },
          },
          include: {
            document: {
              include: { versions: { where: { isPrimary: true }, take: 1 } },
            },
          },
        })
      : null;
    if (data.dataroomDocumentId && !assignment)
      throw new RoomAccessError(404, "Document not found in this room.");
    if (assignment)
      await assertRoomFileAccess(
        context.link.id,
        context.session,
        assignment.documentId,
        "view",
      );
    if (
      data.pageNumber &&
      (!assignment ||
        !assignment.document.versions[0]?.numPages ||
        data.pageNumber > assignment.document.versions[0].numPages)
    )
      throw new RoomAccessError(
        400,
        "Page context must refer to an existing page of the permitted document.",
      );
    const created = await atomic(async (tx) => {
      if (
        !(await tx.dataroom.findFirst({
          where: {
            id: context.room.id,
            teamId: context.room.teamId,
            archivedAt: null,
          },
        }))
      )
        throw new RoomAccessError(404, "This room is no longer available.");
      const members = await eligibleQuestionMembers(context.room, tx),
        assignee =
          members.find((m) => m.userId === context.link.ownerId) ?? members[0];
      if (!assignee)
        throw new RoomAccessError(
          409,
          "No active team member is available to receive this question.",
        );
      const question = await tx.dataroomQuestion.create({
        data: {
          content: data.content,
          status: "unanswered",
          teamId: context.room.teamId,
          dataroomId: context.room.id,
          createdByUserId: null,
          dataroomDocumentId: assignment?.id,
          documentPageNumber: data.pageNumber,
        },
      });
      const now = new Date();
      const conversation = await tx.conversation.create({
        data: {
          questionId: question.id,
          origin: "visitor",
          visibilityMode: "PRIVATE",
          title: data.content.slice(0, 160),
          teamId: context.room.teamId,
          dataroomId: context.room.id,
          linkId: context.link.id,
          initialViewId: context.view.id,
          dataroomDocumentId: assignment?.id,
          documentPageNumber: data.pageNumber,
          documentVersionNumber:
            assignment?.document.versions[0]?.versionNumber,
          lastMessageAt: now,
          participants: {
            create: [
              {
                viewerId: context.viewer.id,
                role: "OWNER",
                receiveNotifications: data.receiveNotifications,
              },
              {
                userId: assignee.userId,
                role: "PARTICIPANT",
                receiveNotifications: true,
              },
            ],
          },
          messages: {
            create: {
              content: data.content,
              viewerId: context.viewer.id,
              viewId: context.view.id,
              isInternalNote: false,
            },
          },
          views: { create: { viewId: context.view.id } },
        },
        include: { messages: { select: { id: true } } },
      });
      await captureQuestion(tx, question.id);
      return {
        questionId: question.id,
        conversationId: conversation.id,
        messageId: conversation.messages[0].id,
      };
    });
    queueConversationEvent({ ...created, kind: "question" });
    return { id: created.questionId, status: "unanswered" };
  }
  if (
    path.length === 2 &&
    path[1] === "notifications" &&
    request.method === "PATCH"
  ) {
    const data = z
      .object({ receiveNotifications: z.boolean() })
      .strict()
      .parse(await request.json());
    const question = await questionInRoom(context.room, path[0]);
    const thread = question.conversations.find(
      (t) =>
        t.initialView?.viewerEmail?.toLowerCase() === context.email &&
        t.participants.some(
          (p) => p.viewerId === context.viewer.id && p.role === "OWNER",
        ),
    );
    if (!thread) throw new RoomAccessError(404, "Question not found.");
    if (thread.dataroomDocumentId) {
      const assignment = await prisma.dataroomDocument.findFirstOrThrow({
        where: { id: thread.dataroomDocumentId, dataroomId: context.room.id },
      });
      await assertRoomFileAccess(
        context.link.id,
        context.session,
        assignment.documentId,
      );
    }
    await prisma.conversationParticipant.updateMany({
      where: {
        conversationId: thread.id,
        viewerId: context.viewer.id,
        role: "OWNER",
      },
      data,
    });
    return data;
  }
  throw new RoomAccessError(405, "Unsupported question operation.");
}
export async function manageQuestions(
  request: NextRequest,
  path: string[],
  room: Scope,
  userId: string,
) {
  if (!path.length && request.method === "GET") {
    const [questions, members, faqs, links] = await Promise.all([
      prisma.dataroomQuestion.findMany({
        where: {
          dataroomId: room.id,
          teamId: room.teamId,
          createdByUserId: null,
          conversations: {
            some: { origin: "visitor", initialView: { verified: true } },
          },
        },
        include: questionInclude,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      }),
      eligibleQuestionMembers(room),
      prisma.dataroomFaqItem.findMany({
        where: { dataroomId: room.id, teamId: room.teamId },
        select: {
          id: true,
          editedQuestion: true,
          answer: true,
          status: true,
          visibilityMode: true,
          viewCount: true,
          linkId: true,
          dataroomDocumentId: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.link.findMany({
        where: {
          dataroomId: room.id,
          teamId: room.teamId,
          linkType: "DATAROOM_LINK",
          deletedAt: null,
        },
        select: { id: true },
      }),
    ]);
    return {
      questions: questions
        .map(teamQuestion)
        .filter((q): q is TeamRoomQuestion => !!q),
      members: members.map((m) => m.user),
      faqs,
      links,
    };
  }
  if (path.length === 1 && request.method === "PATCH") {
    const data = z
      .object({
        status: z.enum(["unanswered", "answered"]).optional(),
        category: z.string().trim().max(80).nullable().optional(),
        priority: z
          .enum(["high", "medium", "low", "none"])
          .nullable()
          .optional(),
      })
      .strict()
      .parse(await request.json());
    return atomic(async (tx) => {
      const q = await questionInRoom(room, path[0], tx);
      if (
        data.status === "answered" &&
        !q.conversations[0].messages.some((m) => m.userId)
      )
        throw new RoomAccessError(
          409,
          "Write a team answer before marking the question answered.",
        );
      await tx.dataroomQuestion.update({ where: { id: q.id }, data });
      return { id: q.id, ...data };
    });
  }
  if (
    path.length === 2 &&
    path[1] === "assignee" &&
    request.method === "PATCH"
  ) {
    const data = z
      .object({ userId: id })
      .strict()
      .parse(await request.json());
    return atomic(async (tx) => {
      const q = await questionInRoom(room, path[0], tx),
        thread = q.conversations[0];
      const members = await eligibleQuestionMembers(room, tx);
      if (!members.some((m) => m.userId === data.userId))
        throw new RoomAccessError(
          403,
          "Choose an active team member with room access.",
        );
      const owner = thread.participants.find(
        (p) => p.viewerId && p.role === "OWNER",
      );
      if (!owner?.viewerId)
        throw new RoomAccessError(
          409,
          "The verified question author is unavailable.",
        );
      await tx.conversationParticipant.deleteMany({
        where: { conversationId: thread.id, userId: { not: null } },
      });
      await tx.conversationParticipant.upsert({
        where: {
          conversationId_viewerId: {
            conversationId: thread.id,
            viewerId: owner.viewerId,
          },
        },
        create: {
          conversationId: thread.id,
          viewerId: owner.viewerId,
          role: "OWNER",
          receiveNotifications: owner.receiveNotifications,
        },
        update: { userId: null, role: "OWNER" },
      });
      const participant = await tx.conversationParticipant.create({
        data: {
          conversationId: thread.id,
          userId: data.userId,
          role: "PARTICIPANT",
          receiveNotifications: true,
        },
        select: { id: true, userId: true, role: true, createdAt: true },
      });
      return { participant };
    });
  }
  if (path.length === 2 && path[1] === "answers" && request.method === "POST") {
    const data = z
      .object({ content: text })
      .strict()
      .parse(await request.json());
    const result = await atomic(async (tx) => {
      const q = await questionInRoom(room, path[0], tx),
        thread = q.conversations[0];
      if (thread.participants.filter((p) => p.userId).length !== 1)
        throw new RoomAccessError(
          409,
          "Repair the question's team participant by reassigning it before answering.",
        );
      const message = await tx.message.create({
        data: {
          conversationId: thread.id,
          userId,
          content: data.content,
          isInternalNote: false,
        },
      });
      await tx.conversation.update({
        where: { id: thread.id },
        data: { lastMessageAt: message.createdAt },
      });
      await tx.dataroomQuestion.update({
        where: { id: q.id },
        data: { status: "answered" },
      });
      return {
        questionId: q.id,
        conversationId: thread.id,
        messageId: message.id,
      };
    });
    queueConversationEvent({ ...result, kind: "answer" });
    return { id: result.messageId, status: "answered" };
  }
  throw new RoomAccessError(405, "Unsupported question operation.");
}
