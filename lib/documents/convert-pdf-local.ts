import { ONE_HOUR } from "@/lib/constants";
import { isTrustedTeam } from "@/lib/edge-config/trusted-teams";
import { getFile } from "@/lib/files/get-file";
import prisma from "@/lib/prisma";

/**
 * In-process PDF page conversion for self-hosted deployments.
 *
 * Upstream Papermark orchestrates conversion through Trigger.dev Cloud
 * (lib/trigger/pdf-to-image-route.ts). Trigger Cloud executors cannot
 * reach a self-hosted deployment's private Postgres/S3, and this
 * deployment runs no Trigger worker, so with a placeholder
 * TRIGGER_SECRET_KEY every upload failed at "Invalid API key" and no
 * pages were ever produced.
 *
 * The actual conversion work has always lived in this app's own API
 * routes (/api/mupdf/get-pages and /api/mupdf/convert-page). This
 * function performs the same orchestration the Trigger route task did —
 * same endpoints, same payloads, same final version update — directly
 * in the app process. Enable per call site with LOCAL_CONVERSION=1.
 *
 * The large-file direct path (convert-pdf-direct, >150 MB, two
 * hardcoded upstream team IDs) is not replicated; the standard path
 * handles every team in this deployment.
 */
export async function convertPdfLocal(payload: {
  documentId: string;
  documentVersionId: string;
  teamId: string;
  versionNumber?: number;
}): Promise<void> {
  const { documentId, documentVersionId, teamId, versionNumber } = payload;
  const tag = `[convert-pdf-local ${documentVersionId}]`;

  try {
    const documentVersion = await prisma.documentVersion.findUnique({
      where: { id: documentVersionId },
      select: { file: true, storageType: true, numPages: true },
    });

    if (!documentVersion) {
      console.error(`${tag} document version not found`);
      return;
    }

    const signedUrl = await getFile({
      type: documentVersion.storageType,
      data: documentVersion.file,
      expiresIn: ONE_HOUR,
    });

    if (!signedUrl) {
      console.error(`${tag} failed to retrieve signed URL`);
      return;
    }

    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.INTERNAL_API_KEY}`,
    };

    let numPages = documentVersion.numPages;

    // Mirror the route task: (re)count pages when unset or exactly 1.
    if (!numPages || numPages === 1) {
      const response = await fetch(`${baseUrl}/api/mupdf/get-pages`, {
        method: "POST",
        body: JSON.stringify({ url: signedUrl }),
        headers,
      });

      if (!response.ok) {
        console.error(`${tag} get-pages failed (status ${response.status})`);
        return;
      }

      const data = (await response.json()) as { numPages: number };
      if (!data.numPages || data.numPages < 1) {
        console.error(`${tag} get-pages returned invalid count`);
        return;
      }
      numPages = data.numPages;
    }

    let trustedTeam = false;
    try {
      trustedTeam = await isTrustedTeam(teamId);
    } catch {
      trustedTeam = false;
    }

    for (let pageNumber = 1; pageNumber <= numPages; pageNumber++) {
      const response = await fetch(`${baseUrl}/api/mupdf/convert-page`, {
        method: "POST",
        body: JSON.stringify({
          documentVersionId,
          pageNumber,
          url: signedUrl,
          teamId,
          trustedTeam,
        }),
        headers,
      });

      if (!response.ok) {
        console.error(
          `${tag} convert-page ${pageNumber}/${numPages} failed (status ${response.status})`,
        );
        return;
      }
    }

    await prisma.documentVersion.update({
      where: { id: documentVersionId },
      data: { numPages, hasPages: true, isPrimary: true },
      select: { id: true },
    });

    if (versionNumber) {
      await prisma.documentVersion.updateMany({
        where: {
          documentId,
          versionNumber: { not: versionNumber },
        },
        data: { isPrimary: false },
      });
    }

    // Best-effort link revalidation, as in the route task.
    try {
      await fetch(
        `${process.env.NEXTAUTH_URL}/api/revalidate?secret=${process.env.REVALIDATE_TOKEN}&documentId=${documentId}`,
      );
    } catch {
      // non-fatal
    }

    console.info(`${tag} conversion complete: ${numPages} page(s)`);
  } catch (error) {
    console.error(`${tag} conversion failed`, error);
  }
}
