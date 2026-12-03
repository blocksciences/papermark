import { NextRequest } from "next/server";

import { z } from "zod";

import prisma from "@/lib/prisma";
import { WatermarkConfigSchema } from "@/lib/types";

import { RoomAccessError } from "./errors";

const watermark = WatermarkConfigSchema.extend({
  text: z.string().trim().min(1).max(500),
  opacity: z.number().min(0.05).max(1),
  fontSize: z.number().min(6).max(200),
}).strict();
export async function manageProtections(
  request: NextRequest,
  path: string[],
  room: { id: string; teamId: string },
) {
  if (!path.length && request.method === "GET") {
    const [links, agreements] = await Promise.all([
      prisma.link.findMany({
        where: {
          dataroomId: room.id,
          teamId: room.teamId,
          linkType: "DATAROOM_LINK",
          audienceType: "GENERAL",
          deletedAt: null,
        },
        select: {
          id: true,
          enableWatermark: true,
          watermarkConfig: true,
          enableAgreement: true,
          agreementId: true,
          enableNotification: true,
        },
      }),
      prisma.agreement.findMany({
        where: {
          teamId: room.teamId,
          deletedAt: null,
          signingProvider: "LEGACY",
          contentType: { in: ["TEXT", "LINK"] },
        },
        select: {
          id: true,
          name: true,
          content: true,
          contentType: true,
          requireName: true,
        },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    return { links, agreements };
  }
  if (
    path[0] === "agreements" &&
    path.length === 1 &&
    request.method === "POST"
  ) {
    const data = z
      .object({
        name: z.string().trim().min(1).max(160),
        content: z.string().trim().min(1).max(50000),
        contentType: z.enum(["TEXT", "LINK"]),
      })
      .strict()
      .parse(await request.json());
    if (data.contentType === "LINK") {
      const url = z.string().url().parse(data.content);
      if (!["https:", "http:"].includes(new URL(url).protocol))
        throw new RoomAccessError(400, "Use an HTTP or HTTPS agreement link.");
    }
    return prisma.agreement.create({
      data: {
        ...data,
        teamId: room.teamId,
        signingProvider: "LEGACY",
        requireName: true,
      },
      select: { id: true, name: true },
    });
  }
  if (path.length === 1 && request.method === "PATCH") {
    const data = z
      .object({
        enableWatermark: z.boolean(),
        watermarkConfig: watermark,
        enableAgreement: z.boolean(),
        agreementId: z.string().nullable(),
        enableNotification: z.boolean(),
      })
      .strict()
      .parse(await request.json());
    const link = await prisma.link.findFirst({
      where: {
        id: path[0],
        dataroomId: room.id,
        teamId: room.teamId,
        linkType: "DATAROOM_LINK",
        audienceType: "GENERAL",
        deletedAt: null,
      },
    });
    if (!link) throw new RoomAccessError(404, "Room link not found.");
    if (data.enableAgreement) {
      const agreement = await prisma.agreement.findFirst({
        where: {
          id: data.agreementId ?? "",
          teamId: room.teamId,
          deletedAt: null,
          signingProvider: "LEGACY",
          contentType: { in: ["TEXT", "LINK"] },
        },
      });
      if (!agreement)
        throw new RoomAccessError(400, "Select a team agreement.");
    }
    return prisma.link.update({
      where: { id: link.id },
      data: {
        ...data,
        ...((data.enableWatermark ||
          data.enableAgreement ||
          data.enableNotification) && {
          emailAuthenticated: true,
          emailProtected: true,
        }),
      },
      select: { id: true },
    });
  }
  throw new RoomAccessError(405, "Unsupported protection operation.");
}
