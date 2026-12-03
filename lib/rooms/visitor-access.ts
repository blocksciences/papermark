import { NextRequest } from "next/server";

import { verifyDataroomSession } from "@/lib/auth/dataroom-auth";
import prisma from "@/lib/prisma";
import { checkViewerEmailAccess } from "@/lib/utils/global-block-list";

import { assertRoomEntry, filterRoomTree } from "./access";
import { RoomAccessError } from "./errors";
import { assertRoomAgreement, assertRoomAvailable } from "./protections";

export async function verifiedRoomVisitor(
  request: NextRequest,
  linkId: string,
) {
  await assertRoomAvailable(linkId);
  const link = await prisma.link.findUnique({
    where: { id: linkId },
    include: { dataroom: true, team: { select: { globalBlockList: true } } },
  });
  if (
    !link?.dataroom ||
    !link.teamId ||
    link.linkType !== "DATAROOM_LINK" ||
    link.dataroom.teamId !== link.teamId ||
    link.deletedAt ||
    link.isArchived ||
    (link.expiresAt && link.expiresAt < new Date())
  )
    throw new RoomAccessError(404, "Link is no longer available.");
  if (
    link.audienceType !== "GENERAL" ||
    link.groupId ||
    link.password ||
    link.dataroom.isFrozen
  )
    throw new RoomAccessError(
      403,
      "This room link is unavailable on this surface.",
    );
  const session = await verifyDataroomSession(
    request,
    link.id,
    link.dataroom.id,
  );
  if (!session?.verified)
    throw new RoomAccessError(401, "Email verification required.");
  const view = await prisma.view.findFirst({
    where: {
      id: session.viewId,
      linkId: link.id,
      dataroomId: link.dataroom.id,
      verified: true,
    },
  });
  if (!view?.viewerEmail)
    throw new RoomAccessError(401, "Email verification required.");
  const email = view.viewerEmail.trim().toLowerCase();
  if (
    checkViewerEmailAccess({
      email,
      allowList: link.allowList,
      denyList: link.denyList,
      globalBlockList: link.team?.globalBlockList,
    }).denied
  )
    throw new RoomAccessError(403, "Access refused for this email address.");
  await assertRoomEntry(linkId, email, session);
  await assertRoomAgreement(linkId, email);
  const viewer = await prisma.viewer.findUnique({
    where: { teamId_email: { teamId: link.teamId, email } },
  });
  if (!viewer) throw new RoomAccessError(401, "Request new verified access.");
  return { link, room: link.dataroom, session, view, viewer, email };
}
export type RoomVisitorContext = Awaited<
  ReturnType<typeof verifiedRoomVisitor>
>;
export async function visibleAssignments(context: RoomVisitorContext) {
  const [folders, documents] = await Promise.all([
    prisma.dataroomFolder.findMany({
      where: { dataroomId: context.room.id },
      select: {
        id: true,
        name: true,
        path: true,
        parentId: true,
        orderIndex: true,
      },
    }),
    prisma.dataroomDocument.findMany({
      where: { dataroomId: context.room.id },
      select: {
        id: true,
        folderId: true,
        orderIndex: true,
        document: {
          select: {
            id: true,
            name: true,
            type: true,
            versions: {
              where: { isPrimary: true },
              take: 1,
              select: { id: true, type: true, hasPages: true },
            },
          },
        },
      },
    }),
  ]);
  return (
    await filterRoomTree(
      { folders, documents },
      context.link.id,
      context.session,
    )
  ).documents;
}
