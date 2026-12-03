import { NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { newId } from "@/lib/id-helper";

import { roomAnalytics } from "../analytics";
import { RoomAccessError } from "../errors";
import { invitationRoster, inviteInvestors } from "./invitations";
import {
  IntegrationError,
  decodeCursor,
  digest,
  encodeCursor,
  equal,
  missing,
} from "./security";
import {
  assertBinding,
  authenticate,
  bindingInclude,
  boundRoom,
  integrationTransaction,
  roomShape,
} from "./state";

async function body(request: NextRequest) {
  if (!request.headers.get("content-type")?.includes("application/json"))
    throw new IntegrationError(400, "invalid_request", "Use application/json.");
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 131072) {
      await reader.cancel();
      throw new IntegrationError(
        400,
        "invalid_request",
        "Request is too large.",
      );
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
const issuance = z
  .object({
    externalReference: z.string().trim().min(1).max(200),
    issuanceId: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(160).default("Data Room"),
    createAdditionalRoom: z.boolean().default(false),
    linkExpiresAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export async function handleIntegration(request: NextRequest, path: string[]) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const who = await authenticate(request),
      method = request.method;
    if (path[0] !== "rooms") throw missing();
    if (path.length === 1 && method === "POST") {
      if (request.nextUrl.search)
        throw new IntegrationError(
          400,
          "invalid_request",
          "Unexpected query parameters.",
        );
      const input = issuance.parse(await body(request)),
        hash = digest(JSON.stringify(input));
      const value = await integrationTransaction(async (tx) => {
        const prior = await tx.roomIntegrationBinding.findUnique({
          where: {
            partitionId_issuanceId: {
              partitionId: who.partitionId,
              issuanceId: input.issuanceId,
            },
          },
          include: bindingInclude,
        });
        if (prior) {
          assertBinding(prior, who.partitionId);
          if (!equal(prior.canonicalRequestHash, hash))
            throw new IntegrationError(
              409,
              "issuance_conflict",
              "Issuance input differs.",
            );
          return { binding: prior, replayed: true };
        }
        if (
          !input.createAdditionalRoom &&
          (await tx.roomIntegrationBinding.findFirst({
            where: {
              partitionId: who.partitionId,
              externalReference: input.externalReference,
            },
          }))
        )
          throw new IntegrationError(
            409,
            "additional_room_requires_opt_in",
            "Explicit additional-room opt-in is required.",
          );
        const expiresAt = input.linkExpiresAt
          ? new Date(input.linkExpiresAt)
          : new Date(Date.now() + 30 * 86400000);
        if (expiresAt <= new Date())
          throw new IntegrationError(
            400,
            "invalid_request",
            "Link expiry must be in the future.",
          );
        const room = await tx.dataroom.create({
          data: {
            pId: newId("dataroom"),
            teamId: who.partition.teamId,
            name: input.name,
            defaultShowBanner: false,
            defaultGroupPermissionStrategy: "HIDDEN_BY_DEFAULT",
            defaultGroupRootItemAccess: "HIDDEN",
            allowBulkDownload: false,
          },
        });
        const group = await tx.viewerGroup.create({
          data: {
            name: "Invited investors",
            dataroomId: room.id,
            teamId: room.teamId,
          },
        });
        const link = await tx.link.create({
          data: {
            teamId: room.teamId,
            dataroomId: room.id,
            linkType: "DATAROOM_LINK",
            emailProtected: true,
            emailAuthenticated: true,
            expiresAt,
            allowDownload: true,
            enableNotification: false,
            showBanner: false,
          },
        });
        const binding = await tx.roomIntegrationBinding.create({
          data: {
            partitionId: who.partitionId,
            teamId: room.teamId,
            roomId: room.id,
            primaryLinkId: link.id,
            defaultGroupId: group.id,
            externalReference: input.externalReference,
            issuanceId: input.issuanceId,
            canonicalRequestHash: hash,
          },
          include: bindingInclude,
        });
        return { binding, replayed: false };
      });
      return NextResponse.json(roomShape(value.binding, value.replayed), {
        status: value.replayed ? 200 : 201,
        headers,
      });
    }
    if (path.length === 1 && method === "GET") {
      const query = z
        .object({
          limit: z.coerce.number().int().min(1).max(100).default(50),
          cursor: z.string().max(2000).optional(),
        })
        .strict()
        .parse(Object.fromEntries(request.nextUrl.searchParams));
      const cursor = query.cursor
        ? decodeCursor(who.partitionId, query.cursor)
        : null;
      const rows = await (
        await import("@/lib/prisma")
      ).default.roomIntegrationBinding.findMany({
        where: {
          partitionId: who.partitionId,
          teamId: who.partition.teamId,
          ...(cursor && {
            OR: [
              { createdAt: { gt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { gt: cursor.id } },
            ],
          }),
        },
        include: bindingInclude,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: query.limit + 1,
      });
      rows.forEach((b) => assertBinding(b, who.partitionId));
      const more = rows.length > query.limit;
      if (more) rows.pop();
      const last = rows.at(-1);
      return NextResponse.json(
        {
          rooms: rows.map((b) => roomShape(b)),
          nextCursor:
            more && last
              ? encodeCursor(who.partitionId, {
                  id: last.id,
                  createdAt: last.createdAt.toISOString(),
                })
              : null,
        },
        { headers },
      );
    }
    if (path.length < 2 || path[1].length > 200) throw missing();
    const b = await boundRoom(who, path[1]);
    if (path.length === 2 && method === "GET") {
      if (request.nextUrl.search)
        throw new IntegrationError(
          400,
          "invalid_request",
          "Unexpected query parameters.",
        );
      return NextResponse.json(roomShape(b), { headers });
    }
    if (path.length === 3 && path[2] === "invitations") {
      if (request.nextUrl.search)
        throw new IntegrationError(
          400,
          "invalid_request",
          "Unexpected query parameters.",
        );
      if (method === "GET")
        return NextResponse.json(await invitationRoster(b), { headers });
      if (method === "POST")
        return NextResponse.json(
          await inviteInvestors(b, who, await body(request)),
          { headers },
        );
    }
    if (path.length === 3 && path[2] === "activity" && method === "GET")
      return NextResponse.json(
        await roomAnalytics(request, { id: b.roomId, teamId: b.teamId }),
        { headers },
      );
    throw missing();
  } catch (e) {
    const error =
      e instanceof IntegrationError
        ? e
        : e instanceof z.ZodError || e instanceof SyntaxError
          ? new IntegrationError(400, "invalid_request", "Invalid request.")
          : e instanceof RoomAccessError && e.status === 404
            ? missing()
            : e instanceof RoomAccessError && e.status === 400
              ? new IntegrationError(400, "invalid_request", "Invalid request.")
              : new IntegrationError(
                  503,
                  "temporarily_unavailable",
                  "Temporarily unavailable.",
                );
    if (error.status === 503) console.error("Room integration request failed");
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      {
        status: error.status,
        headers: {
          ...headers,
          ...(error.status === 429 ? { "Retry-After": "60" } : {}),
        },
      },
    );
  }
}
