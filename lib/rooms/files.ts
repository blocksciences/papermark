import { NextRequest, NextResponse } from "next/server";

import { verifyDataroomSession } from "@/lib/auth/dataroom-auth";
import { getFile } from "@/lib/files/get-file";
import prisma from "@/lib/prisma";
import { WatermarkConfigSchema } from "@/lib/types";

import { assertRoomFileAccess } from "./access";
import { RoomAccessError } from "./errors";
import { createAuditedView } from "./integration/events";
import { assertRoomAvailable, protectionLink } from "./protections";
import { stampRoomFile } from "./watermark";

export async function protectedDownloadUrl(linkId: string, documentId: string) {
  if (!(await protectionLink(linkId))?.enableWatermark) return null;
  const primary = await prisma.documentVersion.findFirst({
    where: { documentId, isPrimary: true },
    select: { id: true },
  });
  if (!primary) throw new RoomAccessError(404, "Document version not found.");
  return protectedFileUrl(linkId, primary.id, "download");
}

export async function protectedFileUrl(
  linkId: string,
  versionId: string,
  action: "view" | "download",
) {
  const link = await protectionLink(linkId);
  if (link?.linkType !== "DATAROOM_LINK" || !link.enableWatermark) return null;
  if (link.audienceType !== "GENERAL")
    throw new RoomAccessError(
      403,
      "This protected room audience requires its original access surface. File delivery refused.",
    );
  const version = await prisma.documentVersion.findUnique({
    where: { id: versionId },
    select: { type: true },
  });
  if (!version || !["pdf", "image"].includes(version.type ?? ""))
    throw new RoomAccessError(
      415,
      "Watermarked delivery supports PDF and image files only. This file is unavailable while watermarking is enabled.",
    );
  return new URL(
    `/api/rooms/file/${encodeURIComponent(linkId)}/${encodeURIComponent(versionId)}?action=${action}`,
    process.env.NEXT_PUBLIC_BASE_URL,
  ).toString();
}
export async function assertRawPagesAllowed(linkId: string) {
  if ((await protectionLink(linkId))?.enableWatermark)
    throw new RoomAccessError(
      403,
      "Open the protected PDF preview; raw page URLs are unavailable for watermarked rooms.",
    );
}
export async function serveProtectedFile(
  request: NextRequest,
  linkId: string,
  versionId: string,
) {
  await assertRoomAvailable(linkId);
  const link = await protectionLink(linkId);
  if (
    !link?.dataroomId ||
    !link.enableWatermark ||
    link.isArchived ||
    link.deletedAt ||
    (link.expiresAt && link.expiresAt < new Date())
  )
    throw new RoomAccessError(404, "Link is no longer available.");
  if (link.audienceType !== "GENERAL")
    throw new RoomAccessError(
      403,
      "This protected room audience is unavailable on this surface.",
    );
  const session = await verifyDataroomSession(
    request,
    link.id,
    link.dataroomId,
  );
  if (!session) throw new RoomAccessError(401, "Email verification required.");
  const version = await prisma.documentVersion.findUnique({
    where: { id: versionId },
    include: { document: { select: { name: true } } },
  });
  if (!version) throw new RoomAccessError(404, "Document version not found.");
  const action =
    request.nextUrl.searchParams.get("action") === "download"
      ? "download"
      : "view";
  await assertRoomFileAccess(link.id, session, version.documentId, action);
  if (!["pdf", "image"].includes(version.type ?? ""))
    throw new RoomAccessError(
      415,
      "Watermarking requires a PDF or image. File delivery refused.",
    );
  const view = await prisma.view.findUnique({
    where: { id: session.viewId },
    select: {
      viewerEmail: true,
      viewerName: true,
      viewerId: true,
      groupId: true,
      verified: true,
    },
  });
  if (!view?.verified || !view.viewerEmail)
    throw new RoomAccessError(401, "Email verification required.");
  const parsed = WatermarkConfigSchema.safeParse(link.watermarkConfig);
  if (!parsed.success || parsed.data.opacity <= 0)
    throw new RoomAccessError(
      403,
      "Watermark configuration is invalid. File delivery refused.",
    );
  const stamp = new Date().toISOString();
  const source = await getFile({
    type: version.storageType,
    data: version.file,
  });
  const response = await fetch(source, {
    cache: "no-store",
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok)
    throw new RoomAccessError(502, "Could not read protected document.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  try {
    const stamped = await stampRoomFile({
      bytes,
      fileType: version.type === "image" ? "image" : "pdf",
      config: parsed.data,
      email: view.viewerEmail,
      timestamp: stamp,
      numPages: version.numPages ?? 1,
    });
    if (action === "download") {
      // P4: ordinary audit rows begin here; no historical protected downloads are inferred.
      try {
        await createAuditedView({
          data: {
            viewType: "DOCUMENT_VIEW",
            linkId: link.id,
            teamId: link.teamId,
            documentId: version.documentId,
            dataroomId: link.dataroomId,
            dataroomViewId: session.viewId,
            viewerId: view.viewerId,
            viewerEmail: view.viewerEmail,
            viewerName: view.viewerName,
            verified: true,
            groupId: view.groupId,
            downloadedAt: new Date(),
            downloadType: "SINGLE",
            downloadMetadata: {
              source: "rooms-protected-file",
              coverageVersion: "P4",
              documentVersionId: version.id,
            },
          },
        });
      } catch (error) {
        console.error(
          "Protected download audit failed:",
          error instanceof Error ? error.message : "Recording failed",
        );
        throw new RoomAccessError(
          503,
          "The download could not be recorded. Try again.",
        );
      }
    }
    // Keep personalized bytes behind a live session. No storage URL or original file key is exposed.
    return new NextResponse(Buffer.from(stamped), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${action === "download" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(version.document.name.replace(/\.[^.]+$/, "")) + ".pdf"}`,
        "Cache-Control": "private, no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
        "X-Room-Watermark-Time": stamp,
      },
    });
  } catch (error) {
    if (error instanceof RoomAccessError) throw error;
    console.error(
      "Room watermark failed:",
      error instanceof Error ? error.message : "PDF stamping failed",
    );
    throw new RoomAccessError(
      422,
      "The document could not be watermarked. File delivery refused.",
    );
  }
}
