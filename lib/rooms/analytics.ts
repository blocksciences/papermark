import { NextRequest } from "next/server";

import { z } from "zod";

import prisma from "@/lib/prisma";

import { PAGE_ANALYTICS_UNAVAILABLE } from "./collaboration-types";
import { RoomAccessError } from "./errors";

type Group = { id: string; name: string; members: { viewerId: string }[] };
export type AuditRow = {
  id: string;
  linkId: string;
  documentId: string | null;
  dataroomViewId: string | null;
  viewerId: string | null;
  viewerEmail: string | null;
  viewerName: string | null;
  verified: boolean;
  viewType: "DATAROOM_VIEW" | "DOCUMENT_VIEW";
  viewedAt: Date;
  downloadedAt: Date | null;
  downloadType: string | null;
  groupId: string | null;
  document: { name: string; teamId: string | null } | null;
};
export function summarizeAudit(
  rows: AuditRow[],
  groups: Group[],
  teamId: string,
) {
  const visitors = new Map<
    string,
    {
      key: string;
      viewerId: string | null;
      email: string | null;
      name: string | null;
      hasVerifiedVisit: boolean;
      recordedGroups: { id: string; name: string }[];
      currentGroups: { id: string; name: string }[];
      firstSeen: string;
      lastSeen: string;
      roomEntries: number;
      documentViews: number;
      distinctDocumentIds: string[];
      downloads: number;
      rowIds: string[];
    }
  >();
  const documents = new Map<
    string,
    {
      id: string;
      name: string;
      views: number;
      uniqueViewerKeys: string[];
      downloads: number;
      lastViewed: string | null;
      rowIds: string[];
    }
  >();
  const sessions = new Map<
    string,
    {
      id: string;
      visitorKey: string;
      entryIncluded: boolean;
      events: {
        id: string;
        kind: string;
        documentId: string | null;
        documentName: string | null;
        time: string;
        downloadedAt: string | null;
        recordedGroupId: string | null;
        verified: boolean;
      }[];
    }
  >();
  for (const row of rows) {
    const key = row.viewerId
      ? "viewer:" + row.viewerId
      : row.viewerEmail
        ? "email:" + row.viewerEmail.toLowerCase()
        : "unknown:" + row.id;
    const times = [row.viewedAt, row.downloadedAt]
      .filter((v): v is Date => !!v)
      .map((v) => v.toISOString())
      .sort();
    let visitor = visitors.get(key);
    if (!visitor) {
      visitor = {
        key,
        viewerId: row.viewerId,
        email: row.viewerEmail,
        name: row.viewerName,
        hasVerifiedVisit: false,
        recordedGroups: [],
        currentGroups: groups
          .filter((g) => g.members.some((m) => m.viewerId === row.viewerId))
          .map((g) => ({ id: g.id, name: g.name })),
        firstSeen: row.viewedAt.toISOString(),
        lastSeen: times.at(-1)!,
        roomEntries: 0,
        documentViews: 0,
        distinctDocumentIds: [],
        downloads: 0,
        rowIds: [],
      };
      visitors.set(key, visitor);
    }
    visitor.firstSeen =
      visitor.firstSeen < row.viewedAt.toISOString()
        ? visitor.firstSeen
        : row.viewedAt.toISOString();
    visitor.lastSeen =
      visitor.lastSeen > times.at(-1)! ? visitor.lastSeen : times.at(-1)!;
    visitor.email = row.viewerEmail ?? visitor.email;
    visitor.name = row.viewerName ?? visitor.name;
    visitor.hasVerifiedVisit ||= row.verified;
    visitor.rowIds.push(row.id);
    if (
      row.groupId &&
      !visitor.recordedGroups.some((g) => g.id === row.groupId)
    )
      visitor.recordedGroups.push({
        id: row.groupId,
        name:
          groups.find((g) => g.id === row.groupId)?.name ??
          "Recorded group unavailable",
      });
    const isOpen = row.viewType === "DOCUMENT_VIEW" && !row.downloadType;
    const isDownload = !!row.downloadedAt;
    if (row.viewType === "DATAROOM_VIEW") visitor.roomEntries++;
    if (isOpen) {
      visitor.documentViews++;
      if (
        row.documentId &&
        !visitor.distinctDocumentIds.includes(row.documentId)
      )
        visitor.distinctDocumentIds.push(row.documentId);
    }
    if (isDownload) visitor.downloads++;
    const name =
      row.document?.teamId === teamId
        ? row.document.name
        : "Unavailable document";
    if (row.documentId) {
      let doc = documents.get(row.documentId);
      if (!doc) {
        doc = {
          id: row.documentId,
          name,
          views: 0,
          uniqueViewerKeys: [],
          downloads: 0,
          lastViewed: null,
          rowIds: [],
        };
        documents.set(row.documentId, doc);
      }
      doc.rowIds.push(row.id);
      if (isOpen) {
        doc.views++;
        if (!doc.uniqueViewerKeys.includes(key)) doc.uniqueViewerKeys.push(key);
        doc.lastViewed =
          !doc.lastViewed || doc.lastViewed < row.viewedAt.toISOString()
            ? row.viewedAt.toISOString()
            : doc.lastViewed;
      }
      if (isDownload) doc.downloads++;
    }
    const sessionId =
      row.viewType === "DATAROOM_VIEW"
        ? row.id
        : (row.dataroomViewId ?? "unlinked:" + row.id);
    let session = sessions.get(sessionId);
    if (!session) {
      session = {
        id: sessionId,
        visitorKey: key,
        entryIncluded: false,
        events: [],
      };
      sessions.set(sessionId, session);
    }
    if (row.viewType === "DATAROOM_VIEW") session.entryIncluded = true;
    session.events.push({
      id: row.id,
      kind:
        row.viewType === "DATAROOM_VIEW"
          ? "Room entry"
          : isOpen
            ? isDownload
              ? "Document open with download recorded"
              : "Document open"
            : "Download audit",
      documentId: row.documentId,
      documentName: row.documentId ? name : null,
      time: row.viewedAt.toISOString(),
      downloadedAt: row.downloadedAt?.toISOString() ?? null,
      recordedGroupId: row.groupId,
      verified: row.verified,
    });
  }
  return {
    visitors: [...visitors.values()].sort((a, b) =>
      b.lastSeen.localeCompare(a.lastSeen),
    ),
    documents: [...documents.values()]
      .map(({ uniqueViewerKeys, ...d }) => ({
        ...d,
        uniqueViewers: uniqueViewerKeys.length,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    sessions: [...sessions.values()].map((s) => ({
      ...s,
      events: s.events.sort(
        (a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id),
      ),
    })),
    sourceRowCount: rows.length,
  };
}
export async function roomAnalytics(
  request: NextRequest,
  room: { id: string; teamId: string },
) {
  const filters = z
    .object({
      from: z.string().datetime({ offset: true }).optional(),
      to: z.string().datetime({ offset: true }).optional(),
      groupId: z.string().min(1).optional(),
      groupMode: z.enum(["recorded", "current"]).default("recorded"),
      history: z.enum(["true", "false"]).default("false"),
    })
    .strict()
    .parse(Object.fromEntries(request.nextUrl.searchParams));
  if (
    filters.from &&
    filters.to &&
    new Date(filters.from) >= new Date(filters.to)
  )
    throw new RoomAccessError(
      400,
      "The end of the date range must be after its start.",
    );
  return prisma.$transaction(
    async (tx) => {
      const current = await tx.dataroom.findUniqueOrThrow({
        where: { id: room.id },
        select: { archivedAt: true },
      });
      const groups = await tx.viewerGroup.findMany({
        where: { dataroomId: room.id, teamId: room.teamId },
        include: { members: { select: { viewerId: true } } },
        orderBy: { name: "asc" },
      });
      if (filters.groupId && !groups.some((g) => g.id === filters.groupId))
        throw new RoomAccessError(404, "Viewer group not found in this room.");
      const activitySuppressed =
        !!current.archivedAt && filters.history !== "true";
      const rows = activitySuppressed
        ? []
        : await tx.view.findMany({
            where: {
              dataroomId: room.id,
              isArchived: false,
              link: {
                dataroomId: room.id,
                teamId: room.teamId,
                linkType: "DATAROOM_LINK",
              },
              OR: [{ teamId: room.teamId }, { teamId: null }],
              viewedAt: {
                ...(filters.from && { gte: new Date(filters.from) }),
                ...(filters.to && { lt: new Date(filters.to) }),
              },
              ...(filters.groupId &&
                (filters.groupMode === "recorded"
                  ? { groupId: filters.groupId }
                  : {
                      viewerId: {
                        in: groups
                          .find((g) => g.id === filters.groupId)!
                          .members.map((m) => m.viewerId),
                      },
                    })),
            },
            select: {
              id: true,
              linkId: true,
              documentId: true,
              dataroomViewId: true,
              viewerId: true,
              viewerEmail: true,
              viewerName: true,
              verified: true,
              viewType: true,
              viewedAt: true,
              downloadedAt: true,
              downloadType: true,
              groupId: true,
              document: { select: { name: true, teamId: true } },
            },
            orderBy: [{ viewedAt: "asc" }, { id: "asc" }],
          });
      const links = await tx.link.findMany({
        where: {
          dataroomId: room.id,
          teamId: room.teamId,
          linkType: "DATAROOM_LINK",
        },
        select: { id: true, enableAgreement: true, agreementId: true },
      });
      const responses = await tx.agreementResponse.findMany({
        where: {
          linkId: { in: links.map((l) => l.id) },
          signingStatus: "COMPLETED",
          signedAt: { not: null },
          view: {
            verified: true,
            dataroomId: room.id,
            link: { teamId: room.teamId },
          },
        },
        select: {
          linkId: true,
          agreementId: true,
          signerEmail: true,
          signedAt: true,
        },
      });
      const firstProtected = await tx.view.findFirst({
        where: {
          dataroomId: room.id,
          isArchived: false,
          link: { teamId: room.teamId, dataroomId: room.id },
          downloadedAt: { not: null },
          downloadMetadata: {
            path: ["source"],
            equals: "rooms-protected-file",
          },
        },
        orderBy: { downloadedAt: "asc" },
        select: { downloadedAt: true },
      });
      const summary = summarizeAudit(rows, groups, room.teamId);
      return {
        ...summary,
        visitors: summary.visitors.map((v) => ({
          ...v,
          agreements: links.map((l) => {
            const accepted = responses
              .filter(
                (r) =>
                  r.linkId === l.id &&
                  r.agreementId === l.agreementId &&
                  r.signerEmail?.toLowerCase() === v.email?.toLowerCase(),
              )
              .sort((a, b) => b.signedAt!.getTime() - a.signedAt!.getTime())[0];
            return {
              linkId: l.id,
              status: !l.enableAgreement
                ? "not required"
                : accepted
                  ? "completed"
                  : "required",
              signedAt: accepted?.signedAt?.toISOString() ?? null,
            };
          }),
        })),
        groups: groups.map((g) => ({ id: g.id, name: g.name })),
        filters,
        activitySuppressed,
        archivedAt: current.archivedAt?.toISOString() ?? null,
        pageAnalytics: PAGE_ANALYTICS_UNAVAILABLE,
        protectedDownloadCoverage: {
          version: "P4",
          firstAvailableRecord:
            firstProtected?.downloadedAt?.toISOString() ?? null,
          note: "Protected-download auditing starts with P4. Historical protected downloads were not recorded and are not estimated.",
        },
        rules: {
          dateRange:
            "View.viewedAt, start inclusive and end exclusive. Last seen also includes downloadedAt on selected rows.",
          documentViews:
            "DOCUMENT_VIEW rows with downloadType null, including legacy open rows subsequently marked downloadedAt.",
          downloads:
            "Rows with downloadedAt set: separate download rows or legacy open rows marked downloaded. Repeated legacy mark-in-place downloads cannot be counted separately.",
          groups:
            "Recorded groupId and current explicit ViewerGroupMembership are separate. GENERAL links normally have no recorded group.",
          sessions:
            "Only selected audit rows; an entry outside the filter or archived is not invented.",
        },
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
export type RoomAnalytics = Awaited<ReturnType<typeof roomAnalytics>>;
