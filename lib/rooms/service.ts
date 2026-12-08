import { NextRequest, NextResponse } from "next/server";

import { Prisma } from "@prisma/client";
import { getServerSession } from "next-auth";
import { z } from "zod";

import {
  resolveBaseBrand,
  teamBrandViewerSelect,
} from "@/ee/features/branding/lib/resolve-base-brand";
import {
  inheritsTeamBrand,
  resolveDisplayedDataroomBrand,
} from "@/ee/features/branding/lib/resolve-dataroom-displayed-brand";
import { authOptions } from "@/lib/auth/auth-options";
import { verifyDataroomSession } from "@/lib/auth/dataroom-auth";
import { newId } from "@/lib/id-helper";
import prisma from "@/lib/prisma";
import { checkViewerEmailAccess } from "@/lib/utils/global-block-list";

import {
  RoomAccessError,
  filterRoomTree,
  isAccessControlledRoomLink,
} from "./access";
import {
  RoomInvitationDeliveryError,
  manageRoomAccess,
} from "./access-management";
import { roomAnalytics } from "./analytics";
import { manageFaq, publishQuestionFaq, visitorFaqs } from "./faqs";
import { serveProtectedFile } from "./files";
import { handleIntegration } from "./integration/api";
import { queueRoomEvent } from "./notifications";
import { manageProtections } from "./protection-management";
import {
  acceptRoomAgreement,
  assertRoomAvailable,
  roomAgreement,
} from "./protections";
import { manageQuestions, visitorQuestions } from "./questions";
import { verifiedRoomVisitor } from "./visitor-access";

class RoomError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const nameSchema = z.string().trim().min(1).max(160);
const folderName = nameSchema.refine(
  (name) => !/[\\/\x00-\x1f]/.test(name) && name !== "." && name !== "..",
  "Folder names cannot contain slashes, control characters, or be . or ..",
);
const id = z.string().min(1).max(200);
const folderId = id.nullable().default(null);
const orderBy = [{ orderIndex: "asc" as const }, { id: "asc" as const }];
const documentSelect = {
  id: true,
  name: true,
  type: true,
  versions: {
    where: { isPrimary: true },
    take: 1,
    select: { id: true, type: true, hasPages: true },
  },
} satisfies Prisma.DocumentSelect;

async function transaction<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(fn, { isolationLevel: "Serializable" });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2034" &&
        attempt < 2
      )
        continue;
      throw error;
    }
  }
}
async function member(userId: string, teamId: string, roomId?: string) {
  const membership = await prisma.userTeam.findUnique({
    where: { userId_teamId: { userId, teamId } },
  });
  if (!membership || membership.blockedAt || membership.status !== "ACTIVE")
    throw new RoomError(403, "Team access required.");
  if (membership.role === "DATAROOM_MEMBER") {
    const grant =
      roomId &&
      (await prisma.userDataroom.findUnique({
        where: { userId_dataroomId: { userId, dataroomId: roomId } },
      }));
    if (!grant || grant.teamId !== teamId)
      throw new RoomError(403, "Room access required.");
  }
  return membership;
}
async function roomAccess(userId: string, roomId: string) {
  const room = await prisma.dataroom.findUnique({ where: { id: roomId } });
  if (!room) throw new RoomError(404, "Room not found.");
  const membership = await member(userId, room.teamId, room.id);
  return { room, membership };
}
async function folderInRoom(
  tx: Prisma.TransactionClient,
  roomId: string,
  target: string | null,
) {
  if (!target) return null;
  const folder = await tx.dataroomFolder.findFirst({
    where: { id: target, dataroomId: roomId },
  });
  if (!folder) throw new RoomError(404, "Folder not found in this room.");
  return folder;
}
async function nextIndex(
  tx: Prisma.TransactionClient,
  roomId: string,
  parentId: string | null,
) {
  const [folders, documents] = await Promise.all([
    tx.dataroomFolder.aggregate({
      where: { dataroomId: roomId, parentId },
      _max: { orderIndex: true },
    }),
    tx.dataroomDocument.aggregate({
      where: { dataroomId: roomId, folderId: parentId },
      _max: { orderIndex: true },
    }),
  ]);
  return (
    Math.max(folders._max.orderIndex ?? -1, documents._max.orderIndex ?? -1) + 1
  );
}
async function tree(roomId: string) {
  const [folders, documents] = await Promise.all([
    prisma.dataroomFolder.findMany({
      where: { dataroomId: roomId },
      orderBy,
      select: {
        id: true,
        name: true,
        parentId: true,
        path: true,
        orderIndex: true,
      },
    }),
    prisma.dataroomDocument.findMany({
      where: { dataroomId: roomId },
      orderBy,
      select: {
        id: true,
        folderId: true,
        orderIndex: true,
        document: { select: documentSelect },
      },
    }),
  ]);
  return { folders, documents };
}

// The visitor surface renders the room's own saved brand (logo, banner,
// colors) — the same resolution as the core viewer (lib/api/links/
// link-data.ts): a dataroom custom brand wins, then the link/dataroom's
// named team brand, then the team's default brand. Public fields only.
async function displayedRoomBrand(link: {
  brandId: string | null;
  dataroom: { id: string; brandId: string | null } | null;
  teamId: string | null;
}) {
  if (!link.dataroom || !link.teamId) return null;
  const dataroomBrand = await prisma.dataroomBrand.findFirst({
    where: { dataroomId: link.dataroom.id },
    select: {
      logo: true,
      hideLogo: true,
      banner: true,
      brandColor: true,
      accentColor: true,
      accentButtonColor: true,
      applyAccentColorToDataroomView: true,
    },
  });
  const teamBrand = await resolveBaseBrand({
    teamId: link.teamId,
    linkBrandId: link.brandId,
    dataroomBrandId: link.dataroom.brandId,
    select: teamBrandViewerSelect,
  });
  const brand = resolveDisplayedDataroomBrand({
    dataroomBrand,
    teamBrand,
    inheritTeamBrand: inheritsTeamBrand({
      linkBrandId: link.brandId,
      dataroomBrandId: link.dataroom.brandId,
      hasDataroomBrand: Boolean(dataroomBrand),
    }),
  });
  if (!brand) return null;
  return {
    logo: brand.logo ?? null,
    hideLogo: brand.hideLogo ?? false,
    banner: brand.banner ?? null,
    brandColor: brand.brandColor ?? null,
    accentColor: brand.accentColor ?? null,
    accentButtonColor: brand.accentButtonColor ?? null,
    applyAccentColorToDataroomView:
      brand.applyAccentColorToDataroomView ?? false,
  };
}

// The core owns verification, cookies, identity binding, and view recording.
// This read surface only exposes the tree after the core dataroom session passes.
async function shared(request: NextRequest, linkId: string) {
  await assertRoomAvailable(linkId);
  const link = await prisma.link.findUnique({
    where: { id: linkId },
    include: { dataroom: true, team: { select: { globalBlockList: true } } },
  });
  if (
    !link ||
    link.linkType !== "DATAROOM_LINK" ||
    !link.dataroom ||
    !link.teamId ||
    link.dataroom.teamId !== link.teamId ||
    link.deletedAt ||
    link.isArchived
  )
    throw new RoomError(404, "Link is no longer available.");
  if (link.expiresAt && link.expiresAt < new Date())
    throw new RoomError(404, "Link has expired.");
  if (link.dataroom.isFrozen)
    throw new RoomError(403, "This data room has been closed.");
  // P1 creates general links only. Other protection modes must stay on their existing core surface.
  if (link.audienceType !== "GENERAL" || link.groupId || link.password) {
    throw new RoomError(403, "This link requires its original access page.");
  }
  const controlled = await isAccessControlledRoomLink(link.id);
  const session = await verifyDataroomSession(
    request,
    link.id,
    link.dataroom.id,
  );
  if (
    !session ||
    ((link.emailAuthenticated || controlled) && !session.verified)
  ) {
    return NextResponse.json(
      {
        verificationRequired: true,
        emailAuthenticated: link.emailAuthenticated || controlled,
        linkId: link.id,
        dataroomId: link.dataroom.id,
        brand: await displayedRoomBrand(link),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const view = await prisma.view.findFirst({
    where: {
      id: session.viewId,
      linkId: link.id,
      dataroomId: link.dataroom.id,
    },
  });
  if (!view || (link.emailAuthenticated && !view.verified))
    throw new RoomError(401, "Request new access.");
  const access = checkViewerEmailAccess({
    email: view.viewerEmail ?? undefined,
    allowList: link.allowList,
    denyList: link.denyList,
    globalBlockList: link.team?.globalBlockList,
  });
  if (access.denied) throw new RoomError(403, "Unauthorized access.");
  const gate = await roomAgreement(linkId, view.viewerEmail ?? "");
  if (gate && !gate.response)
    return NextResponse.json(
      {
        linkId,
        dataroomId: link.dataroom.id,
        viewId: session.viewId,
        email: view.viewerEmail,
        brand: await displayedRoomBrand(link),
        agreementRequired: true,
        agreement: {
          id: gate.agreement.id,
          name: gate.agreement.name,
          content: gate.agreement.content,
          contentType: gate.agreement.contentType,
          requireName: gate.agreement.requireName,
        },
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  queueRoomEvent({
    linkId,
    type: "DATAROOM_VIEW",
    email: view.viewerEmail ?? "",
  });
  return NextResponse.json(
    {
      linkId: link.id,
      dataroomId: link.dataroom.id,
      name: link.dataroom.name,
      email: view.viewerEmail,
      viewId: session.viewId,
      verified: session.verified && view.verified,
      brand: await displayedRoomBrand(link),
      ...(await filterRoomTree(await tree(link.dataroom.id), link.id, session)),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

async function manage(request: NextRequest, path: string[], userId: string) {
  const method = request.method;
  if (!path.length) {
    if (method === "GET") {
      const teamId = id.parse(request.nextUrl.searchParams.get("teamId"));
      const membership = await prisma.userTeam.findUnique({
        where: { userId_teamId: { userId, teamId } },
      });
      if (!membership || membership.blockedAt || membership.status !== "ACTIVE")
        throw new RoomError(403, "Team access required.");
      return prisma.dataroom.findMany({
        where: {
          teamId,
          archivedAt:
            request.nextUrl.searchParams.get("archived") === "true"
              ? { not: null }
              : null,
          ...(membership.role === "DATAROOM_MEMBER"
            ? { userDatarooms: { some: { userId, teamId } } }
            : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        select: { id: true, name: true, archivedAt: true },
      });
    }
    if (method === "POST") {
      const data = z
        .object({ teamId: id, name: nameSchema })
        .strict()
        .parse(await request.json());
      await member(userId, data.teamId);
      return prisma.dataroom.create({
        data: { ...data, pId: newId("dataroom"), defaultShowBanner: false },
        select: { id: true, name: true },
      });
    }
  }
  if (path.length === 1 && path[0] === "teams" && method === "GET") {
    const memberships = await prisma.userTeam.findMany({
      where: { userId, blockedAt: null, status: "ACTIVE" },
      select: { role: true, team: { select: { id: true, name: true } } },
      orderBy: { teamId: "asc" },
    });
    return memberships.map(({ team, role }) => ({
      ...team,
      canCreate: role !== "DATAROOM_MEMBER",
    }));
  }
  const roomId = id.parse(path[0]);
  const { room, membership } = await roomAccess(userId, roomId);
  if (path[1] === "analytics" && path.length === 2 && method === "GET")
    return roomAnalytics(request, room);
  if (path[1] === "questions") {
    if (path.length === 4 && path[3] === "faq" && method === "POST")
      return publishQuestionFaq(request, room, path[2], userId);
    return manageQuestions(request, path.slice(2), room, userId);
  }
  if (path[1] === "faqs" && path.length === 3)
    return manageFaq(request, room, path[2]);
  if (path[1] === "protections")
    return manageProtections(request, path.slice(2), room);
  if (path[1] === "archive" && path.length === 2 && method === "PATCH") {
    if (membership.role !== "ADMIN")
      throw new RoomError(403, "A team owner must archive or restore a room.");
    const data = z
      .object({ archived: z.boolean() })
      .strict()
      .parse(await request.json());
    return prisma.dataroom.update({
      where: { id: room.id },
      data: { archivedAt: data.archived ? new Date() : null },
      select: { id: true, archivedAt: true },
    });
  }
  if (path[1] === "access")
    return manageRoomAccess(request, path.slice(2), room, userId);
  if (path.length === 1) {
    if (method === "PATCH") {
      const data = z
        .object({ name: nameSchema })
        .strict()
        .parse(await request.json());
      return prisma.dataroom.update({
        where: { id: room.id },
        data,
        select: { id: true, name: true },
      });
    }
    if (method === "GET") {
      const availableDocuments =
        membership.role === "DATAROOM_MEMBER"
          ? []
          : await prisma.document.findMany({
              where: { teamId: room.teamId },
              select: { id: true, name: true, type: true },
              orderBy: [{ name: "asc" }, { id: "asc" }],
            });
      const links = await prisma.link.findMany({
        where: {
          dataroomId: room.id,
          linkType: "DATAROOM_LINK",
          deletedAt: null,
        },
        select: {
          id: true,
          expiresAt: true,
          emailAuthenticated: true,
          isArchived: true,
        },
        orderBy: { createdAt: "desc" },
      });
      return {
        id: room.id,
        name: room.name,
        teamId: room.teamId,
        archivedAt: room.archivedAt,
        canArchive: membership.role === "ADMIN",
        ...(await tree(room.id)),
        availableDocuments,
        links,
      };
    }
  }
  if (path[1] === "folders") {
    if (path.length === 2 && method === "POST") {
      const data = z
        .object({ name: folderName, parentId: folderId })
        .strict()
        .parse(await request.json());
      return transaction(async (tx) => {
        const parent = await folderInRoom(tx, room.id, data.parentId);
        return tx.dataroomFolder.create({
          data: {
            dataroomId: room.id,
            name: data.name,
            parentId: data.parentId,
            path: (parent?.path ?? "") + "/" + data.name,
            orderIndex: await nextIndex(tx, room.id, data.parentId),
          },
        });
      });
    }
    if (path.length === 3 && method === "PATCH") {
      const data = z
        .object({ name: folderName })
        .strict()
        .parse(await request.json());
      return transaction(async (tx) => {
        const folder = (await folderInRoom(tx, room.id, path[2]))!;
        const parent = await folderInRoom(tx, room.id, folder.parentId);
        const newPath = (parent?.path ?? "") + "/" + data.name;
        const descendants = await tx.dataroomFolder.findMany({
          where: {
            dataroomId: room.id,
            path: { startsWith: folder.path + "/" },
          },
        });
        await tx.dataroomFolder.update({
          where: { id: folder.id },
          data: { name: data.name, path: newPath },
        });
        for (const child of descendants)
          await tx.dataroomFolder.update({
            where: { id: child.id },
            data: { path: newPath + child.path.slice(folder.path.length) },
          });
        return { id: folder.id, name: data.name, path: newPath };
      });
    }
    if (path.length === 3 && method === "DELETE") {
      return transaction(async (tx) => {
        const folder = (await folderInRoom(tx, room.id, path[2]))!;
        const count = await tx.dataroomFolder.count({
          where: { dataroomId: room.id, parentId: folder.id },
        });
        const documents = await tx.dataroomDocument.count({
          where: { dataroomId: room.id, folderId: folder.id },
        });
        if (count || documents)
          throw new RoomError(
            409,
            "Remove this folder's documents and child folders first.",
          );
        await tx.dataroomFolder.delete({ where: { id: folder.id } });
        return { deleted: true };
      });
    }
  }
  if (path[1] === "documents") {
    if (path.length === 2 && method === "POST") {
      if (membership.role === "DATAROOM_MEMBER")
        throw new RoomError(403, "Team-wide document access required.");
      const data = z
        .object({ documentId: id, folderId })
        .strict()
        .parse(await request.json());
      return transaction(async (tx) => {
        const document = await tx.document.findFirst({
          where: { id: data.documentId, teamId: room.teamId },
          select: { id: true },
        });
        if (!document) throw new RoomError(404, "Team document not found.");
        await folderInRoom(tx, room.id, data.folderId);
        return tx.dataroomDocument.create({
          data: {
            ...data,
            dataroomId: room.id,
            orderIndex: await nextIndex(tx, room.id, data.folderId),
          },
        });
      });
    }
    if (path.length === 3 && (method === "DELETE" || method === "PATCH")) {
      const data =
        method === "PATCH"
          ? z
              .object({ folderId })
              .strict()
              .parse(await request.json())
          : null;
      return transaction(async (tx) => {
        const assignment = await tx.dataroomDocument.findFirst({
          where: { id: path[2], dataroomId: room.id },
        });
        if (!assignment) throw new RoomError(404, "Room document not found.");
        if (!data) {
          await tx.dataroomDocument.delete({ where: { id: assignment.id } });
          return { removed: true };
        }
        await folderInRoom(tx, room.id, data.folderId);
        return tx.dataroomDocument.update({
          where: { id: assignment.id },
          data: {
            folderId: data.folderId,
            orderIndex: await nextIndex(tx, room.id, data.folderId),
          },
        });
      });
    }
  }
  if (path[1] === "order" && path.length === 2 && method === "PUT") {
    const data = z
      .object({
        folderId,
        items: z
          .array(
            z.object({ id, type: z.enum(["folder", "document"]) }).strict(),
          )
          .max(2000),
      })
      .strict()
      .parse(await request.json());
    return transaction(async (tx) => {
      await folderInRoom(tx, room.id, data.folderId);
      const folders = await tx.dataroomFolder.findMany({
        where: { dataroomId: room.id, parentId: data.folderId },
        select: { id: true },
      });
      const documents = await tx.dataroomDocument.findMany({
        where: { dataroomId: room.id, folderId: data.folderId },
        select: { id: true },
      });
      const expected = [
        ...folders.map((f) => "folder:" + f.id),
        ...documents.map((d) => "document:" + d.id),
      ].sort();
      const actual = data.items.map((item) => item.type + ":" + item.id).sort();
      if (JSON.stringify(expected) !== JSON.stringify(actual))
        throw new RoomError(
          409,
          "Ordering must include every item in this folder exactly once. Reload and try again.",
        );
      for (const [orderIndex, item] of data.items.entries()) {
        if (item.type === "folder")
          await tx.dataroomFolder.update({
            where: { id: item.id },
            data: { orderIndex },
          });
        else
          await tx.dataroomDocument.update({
            where: { id: item.id },
            data: { orderIndex },
          });
      }
      return { reordered: true };
    });
  }
  if (path[1] === "links" && path.length === 2 && method === "POST") {
    const data = z
      .object({
        expiresAt: z.string().datetime(),
        emailAuthenticated: z.boolean().default(true),
      })
      .strict()
      .parse(await request.json());
    if (new Date(data.expiresAt) <= new Date())
      throw new RoomError(400, "Choose a future expiry date.");
    return transaction(async (tx) => {
      const grouped = !!(await tx.viewerGroup.count({
        where: { dataroomId: room.id },
      }));
      return tx.link.create({
        data: {
          dataroomId: room.id,
          teamId: room.teamId,
          linkType: "DATAROOM_LINK",
          ownerId: userId,
          expiresAt: new Date(data.expiresAt),
          emailProtected: true,
          emailAuthenticated: data.emailAuthenticated || grouped,
          allowDownload: grouped,
          enableNotification: false,
          showBanner: false,
          allowList: [],
          denyList: [],
        },
        select: { id: true, expiresAt: true, emailAuthenticated: true },
      });
    });
  }
  if (path[1] === "links" && path.length === 3 && method === "PATCH") {
    const data = z
      .object({
        expiresAt: z.string().datetime().optional(),
      })
      .strict()
      .refine((value) => Object.keys(value).length > 0)
      .parse(await request.json());
    const link = await prisma.link.findFirst({
      where: {
        id: path[2],
        dataroomId: room.id,
        teamId: room.teamId,
        linkType: "DATAROOM_LINK",
        deletedAt: null,
      },
    });
    if (!link) throw new RoomError(404, "Room link not found.");
    return prisma.link.update({
      where: { id: link.id },
      data: {
        ...data,
        expiresAt: data.expiresAt ? new Date(data.expiresAt) : undefined,
      },
      select: {
        id: true,
        expiresAt: true,
        emailAuthenticated: true,
        isArchived: true,
      },
    });
  }
  throw new RoomError(405, "Unsupported room operation.");
}

export async function handleRoomRequest(request: NextRequest, path: string[]) {
  if (path[0] === "integration" && path[1] === "v1")
    return handleIntegration(request, path.slice(2));
  try {
    if (
      path.length === 2 &&
      path[0] === "entry" &&
      path[1] === "domain" &&
      request.method === "GET"
    ) {
      const link = await prisma.link.findFirst({
        where: {
          slug: request.nextUrl.searchParams.get("slug") ?? "",
          domain: { slug: request.nextUrl.searchParams.get("domain") ?? "" },
        },
        select: { id: true },
      });
      return NextResponse.json(
        {
          controlled: !!link && (await isAccessControlledRoomLink(link.id)),
          linkId: link?.id,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    if (path.length === 3 && path[0] === "file" && request.method === "GET")
      return await serveProtectedFile(request, path[1], path[2]);
    if (path.length === 2 && path[0] === "entry" && request.method === "GET")
      return NextResponse.json(
        { controlled: await isAccessControlledRoomLink(path[1]) },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    if (path.length === 2 && path[0] === "shared" && request.method === "GET")
      return await shared(request, path[1]);
    if (!["GET", "HEAD"].includes(request.method)) {
      const origin = request.headers.get("origin");
      if (origin) {
        let parsed: URL;
        try {
          parsed = new URL(origin);
        } catch {
          throw new RoomError(403, "Cross-origin requests are not allowed.");
        }
        if (
          parsed.host !== request.headers.get("host") ||
          parsed.protocol !== request.nextUrl.protocol
        )
          throw new RoomError(403, "Cross-origin requests are not allowed.");
      }
      if (
        request.method !== "DELETE" &&
        !request.headers.get("content-type")?.includes("application/json")
      )
        throw new RoomError(415, "Use application/json.");
    }
    if (
      path.length === 3 &&
      path[0] === "shared" &&
      path[2] === "agreement" &&
      request.method === "POST"
    ) {
      await assertRoomAvailable(path[1]);
      const link = await prisma.link.findUnique({
        where: { id: path[1] },
        select: { dataroomId: true },
      });
      if (!link?.dataroomId) throw new RoomError(404, "Room link not found.");
      const verified = await verifyDataroomSession(
        request,
        path[1],
        link.dataroomId,
      );
      if (!verified?.verified)
        throw new RoomError(401, "Email verification required.");
      const data = z
        .object({
          agreementId: id,
          signerName: z.string().trim().max(200),
          accepted: z.literal(true),
        })
        .strict()
        .parse(await request.json());
      return NextResponse.json(
        await acceptRoomAgreement(
          path[1],
          verified,
          data.agreementId,
          data.signerName,
        ),
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    if (
      path.length >= 3 &&
      path[0] === "shared" &&
      (path[2] === "questions" || path[2] === "faqs")
    ) {
      const context = await verifiedRoomVisitor(request, path[1]);
      return NextResponse.json(
        await (path[2] === "questions"
          ? visitorQuestions(request, path.slice(3), context)
          : visitorFaqs(request, path.slice(3), context)),
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const session = await getServerSession(authOptions);
    const userId = (session?.user as { id?: string } | undefined)?.id;
    if (!userId) throw new RoomError(401, "Sign in to manage rooms.");
    return NextResponse.json(await manage(request, path, userId), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof RoomInvitationDeliveryError)
      return NextResponse.json(
        {
          message: error.message,
          error: error.message,
          invitation: { id: error.invitationId, status: "FAILED" },
          messageId: null,
        },
        { status: 502 },
      );
    if (error instanceof RoomError || error instanceof RoomAccessError)
      return NextResponse.json(
        { message: error.message },
        { status: error.status },
      );
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return NextResponse.json(
        {
          message: "Invalid request.",
          ...(error instanceof z.ZodError && { issues: error.flatten() }),
        },
        { status: 400 },
      );
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      ["P2002", "P2034"].includes(error.code)
    )
      return NextResponse.json(
        { message: "An item already exists or changed. Reload and try again." },
        { status: 409 },
      );
    console.error(
      "Room operation failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
    return NextResponse.json(
      { message: "Room operation failed. Try again." },
      { status: 500 },
    );
  }
}
