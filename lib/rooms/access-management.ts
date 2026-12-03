import { NextRequest } from "next/server";

import { Prisma } from "@prisma/client";
import { z } from "zod";

import prisma from "@/lib/prisma";
import { validateList } from "@/lib/utils";

import { RoomAccessError } from "./access";
import { roomMailConfigured, sendRoomInvitation } from "./mail";

const id = z.string().min(1).max(200);
const name = z.string().trim().min(1).max(160);
export class RoomInvitationDeliveryError extends Error {
  constructor(
    public invitationId: string,
    message: string,
  ) {
    super(message);
  }
}
async function atomic<T>(
  action: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      return await prisma.$transaction(action, {
        isolationLevel: "Serializable",
      });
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
type Scope = { id: string; teamId: string; name: string };
async function linkInRoom(room: Scope, linkId: string) {
  const link = await prisma.link.findFirst({
    where: {
      id: linkId,
      dataroomId: room.id,
      teamId: room.teamId,
      linkType: "DATAROOM_LINK",
      audienceType: "GENERAL",
      deletedAt: null,
    },
  });
  if (!link) throw new RoomAccessError(404, "Room link not found.");
  return link;
}
async function groupInRoom(room: Scope, groupId: string) {
  const group = await prisma.viewerGroup.findFirst({
    where: { id: groupId, dataroomId: room.id, teamId: room.teamId },
  });
  if (!group) throw new RoomAccessError(404, "Viewer group not found.");
  return group;
}
export async function manageRoomAccess(
  request: NextRequest,
  path: string[],
  room: Scope,
  userId: string,
) {
  const method = request.method;
  if (!path.length && method === "GET") {
    const [groups, invitations, links, defaults] = await Promise.all([
      prisma.viewerGroup.findMany({
        where: { dataroomId: room.id, teamId: room.teamId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: {
          members: {
            include: { viewer: { select: { id: true, email: true } } },
          },
          accessControls: true,
        },
      }),
      prisma.viewerInvitation.findMany({
        where: { link: { dataroomId: room.id, teamId: room.teamId } },
        include: {
          viewer: { select: { id: true, email: true, verified: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      }),
      prisma.link.findMany({
        where: {
          dataroomId: room.id,
          teamId: room.teamId,
          deletedAt: null,
          linkType: "DATAROOM_LINK",
        },
        select: {
          id: true,
          allowList: true,
          denyList: true,
          emailAuthenticated: true,
        },
      }),
      prisma.dataroom.findUniqueOrThrow({
        where: { id: room.id },
        select: {
          defaultGroupPermissionStrategy: true,
          defaultGroupRootItemAccess: true,
        },
      }),
    ]);
    return {
      mailConfigured: roomMailConfigured(),
      groups,
      invitations,
      links: links.map((link) => ({
        ...link,
        enableAllowList: link.allowList.length > 0,
      })),
      ...defaults,
    };
  }
  if (path[0] === "defaults" && path.length === 1 && method === "PATCH") {
    const data = z
      .object({
        defaultGroupPermissionStrategy: z.enum([
          "INHERIT_FROM_PARENT",
          "HIDDEN_BY_DEFAULT",
          "ASK_EVERY_TIME",
        ]),
        defaultGroupRootItemAccess: z.enum([
          "VIEW_ONLY",
          "VIEW_AND_DOWNLOAD",
          "HIDDEN",
        ]),
      })
      .strict()
      .parse(await request.json());
    await prisma.dataroom.update({ where: { id: room.id }, data });
    return data;
  }
  if (path[0] === "links" && path.length === 2 && method === "PATCH") {
    const data = z
      .object({
        enableAllowList: z.boolean(),
        allowList: z.string().max(50000),
      })
      .strict()
      .parse(await request.json());
    await linkInRoom(room, id.parse(path[1]));
    const list = validateList(data.allowList);
    if (data.enableAllowList && (list.invalid.length || !list.valid.length))
      throw new RoomAccessError(
        400,
        "An enabled allowlist needs at least one valid email or @domain. Invalid: " +
          list.invalid.join(", "),
      );
    const link = await prisma.link.update({
      where: { id: path[1] },
      data: {
        allowList: data.enableAllowList ? list.valid : [],
        ...(data.enableAllowList && {
          emailProtected: true,
          emailAuthenticated: true,
        }),
      },
      select: { id: true, allowList: true },
    });
    return { ...link, enableAllowList: link.allowList.length > 0 };
  }
  if (path[0] === "groups" && path.length === 1 && method === "POST") {
    const data = z
      .object({ name })
      .strict()
      .parse(await request.json());
    return atomic(async (tx) => {
      const group = await tx.viewerGroup.create({
        data: {
          name: data.name,
          dataroomId: room.id,
          teamId: room.teamId,
          domains: [],
          allowAll: false,
        },
      });
      await tx.link.updateMany({
        where: {
          dataroomId: room.id,
          linkType: "DATAROOM_LINK",
          audienceType: "GENERAL",
          permissionGroupId: null,
        },
        data: {
          emailProtected: true,
          emailAuthenticated: true,
          allowDownload: true,
        },
      });
      return group;
    });
  }
  if (
    path[0] === "groups" &&
    path.length === 3 &&
    path[2] === "members" &&
    method === "POST"
  ) {
    await groupInRoom(room, path[1]);
    const data = z
      .object({ viewerId: id })
      .strict()
      .parse(await request.json());
    const invited = await prisma.viewerInvitation.findFirst({
      where: {
        viewerId: data.viewerId,
        status: "SENT",
        viewer: { teamId: room.teamId },
        link: { dataroomId: room.id, teamId: room.teamId },
      },
    });
    if (!invited)
      throw new RoomAccessError(
        403,
        "Only successfully invited viewers can be added.",
      );
    return prisma.viewerGroupMembership.upsert({
      where: {
        viewerId_groupId: { viewerId: data.viewerId, groupId: path[1] },
      },
      create: { viewerId: data.viewerId, groupId: path[1] },
      update: {},
    });
  }
  if (
    path[0] === "groups" &&
    path.length === 4 &&
    path[2] === "members" &&
    method === "DELETE"
  ) {
    await groupInRoom(room, path[1]);
    await prisma.viewerGroupMembership.deleteMany({
      where: { viewerId: path[3], groupId: path[1] },
    });
    return { removed: true };
  }
  if (
    path[0] === "groups" &&
    path.length === 3 &&
    path[2] === "permissions" &&
    method === "PUT"
  ) {
    await groupInRoom(room, path[1]);
    const data = z
      .object({
        permissions: z
          .array(
            z
              .object({
                itemId: id,
                itemType: z.enum(["DATAROOM_FOLDER", "DATAROOM_DOCUMENT"]),
                canView: z.boolean(),
                canDownload: z.boolean(),
              })
              .strict(),
          )
          .max(2000),
      })
      .strict()
      .parse(await request.json());
    if (
      new Set(data.permissions.map((row) => row.itemId)).size !==
      data.permissions.length
    )
      throw new RoomAccessError(400, "Duplicate permission item.");
    if (data.permissions.some((row) => row.canDownload && !row.canView))
      throw new RoomAccessError(400, "Download requires view permission.");
    return atomic(async (tx) => {
      const [folders, docs] = await Promise.all([
        tx.dataroomFolder.findMany({
          where: { dataroomId: room.id },
          select: { id: true },
        }),
        tx.dataroomDocument.findMany({
          where: { dataroomId: room.id },
          select: { id: true },
        }),
      ]);
      const items = new Set([
        ...folders.map((f) => "DATAROOM_FOLDER:" + f.id),
        ...docs.map((d) => "DATAROOM_DOCUMENT:" + d.id),
      ]);
      if (
        data.permissions.some(
          (row) => !items.has(row.itemType + ":" + row.itemId),
        )
      )
        throw new RoomAccessError(
          404,
          "Permission item does not belong to this room.",
        );
      await tx.viewerGroupAccessControls.deleteMany({
        where: { groupId: path[1] },
      });
      if (data.permissions.length)
        await tx.viewerGroupAccessControls.createMany({
          data: data.permissions.map((row) => ({ ...row, groupId: path[1] })),
        });
      return { saved: true };
    });
  }
  if (path[0] === "invitations" && path.length === 1 && method === "POST") {
    const data = z
      .object({
        linkId: id,
        email: z
          .string()
          .trim()
          .email()
          .max(254)
          .transform((email) => email.toLowerCase()),
        groupId: id.nullable().optional(),
        customMessage: z.string().trim().max(2000).optional(),
      })
      .strict()
      .parse(await request.json());
    await linkInRoom(room, data.linkId);
    if (data.groupId) await groupInRoom(room, data.groupId);
    const viewer = await prisma.viewer.upsert({
      where: { teamId_email: { teamId: room.teamId, email: data.email } },
      create: { teamId: room.teamId, email: data.email },
      update: {},
    });
    const invitation = await prisma.viewerInvitation.create({
      data: {
        viewerId: viewer.id,
        linkId: data.linkId,
        groupId: data.groupId,
        customMessage: data.customMessage,
        invitedBy: userId,
        sentAt: new Date(),
        status: "FAILED",
      },
    });
    // FAILED is the safe initial state: SENT is written only after a genuine provider message ID.
    try {
      const delivery = await sendRoomInvitation({
        invitationId: invitation.id,
        email: data.email,
        roomName: room.name,
        linkId: data.linkId,
        customMessage: data.customMessage,
      });
      const sent = await atomic((tx) =>
        finalizeRoomInvitation(tx, invitation.id),
      );
      return { invitation: sent, ...delivery };
    } catch (error) {
      await prisma.viewerInvitation.updateMany({
        where: { id: invitation.id },
        data: { status: "FAILED" },
      });
      throw new RoomInvitationDeliveryError(
        invitation.id,
        error instanceof Error ? error.message : "Invitation delivery failed.",
      );
    }
  }
  if (path[0] === "invitations" && path.length === 2 && method === "DELETE") {
    return atomic(async (tx) => {
      const invitation = await tx.viewerInvitation.findFirst({
        where: {
          id: path[1],
          link: { dataroomId: room.id, teamId: room.teamId },
        },
        include: { viewer: true, link: true },
      });
      if (!invitation) throw new RoomAccessError(404, "Invitation not found.");
      const email = invitation.viewer.email.toLowerCase();
      await tx.viewerGroupMembership.deleteMany({
        where: {
          viewerId: invitation.viewerId,
          group: { dataroomId: room.id, teamId: room.teamId },
        },
      });
      await tx.viewerInvitation.deleteMany({
        where: { viewerId: invitation.viewerId, linkId: invitation.linkId },
      });
      await tx.link.update({
        where: { id: invitation.linkId },
        data: { denyList: [...new Set([...invitation.link.denyList, email])] },
      });
      return {
        revoked: true,
        viewerId: invitation.viewerId,
        linkId: invitation.linkId,
      };
    });
  }
  throw new RoomAccessError(405, "Unsupported access-control operation.");
}

export async function finalizeRoomInvitation(
  tx: Prisma.TransactionClient,
  invitationId: string,
) {
  const invitation = await tx.viewerInvitation.findUniqueOrThrow({
    where: { id: invitationId },
    include: { viewer: true, link: true, group: true },
  });
  if (
    !invitation.link.teamId ||
    invitation.viewer.teamId !== invitation.link.teamId ||
    (invitation.group &&
      (invitation.group.teamId !== invitation.link.teamId ||
        invitation.group.dataroomId !== invitation.link.dataroomId))
  )
    throw new RoomAccessError(404, "Invitation not found.");
  const row = await tx.viewerInvitation.update({
    where: { id: invitationId },
    data: { status: "SENT", sentAt: new Date() },
  });
  if (invitation.groupId)
    await tx.viewerGroupMembership.upsert({
      where: {
        viewerId_groupId: {
          viewerId: invitation.viewerId,
          groupId: invitation.groupId,
        },
      },
      create: { viewerId: invitation.viewerId, groupId: invitation.groupId },
      update: {},
    });
  const link = await tx.link.findUniqueOrThrow({
    where: { id: invitation.linkId },
  });
  await tx.link.update({
    where: { id: link.id },
    data: {
      emailProtected: true,
      emailAuthenticated: true,
      denyList: link.denyList.filter(
        (entry) => entry.toLowerCase() !== invitation.viewer.email,
      ),
      ...(invitation.groupId &&
        !link.permissionGroupId && { allowDownload: true }),
    },
  });
  return row;
}
