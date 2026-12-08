import type { NextApiRequest, NextApiResponse } from "next";

import { getServerSession } from "next-auth/next";

import { verifyPreviewSession } from "@/lib/auth/preview-auth";
import { getFile } from "@/lib/files/get-file";
import { signPageLinks } from "@/lib/files/sign-page-links";
import prisma from "@/lib/prisma";
import type { CustomUser } from "@/lib/types";
import { log } from "@/lib/utils";

import { authOptions } from "../auth/[...nextauth]";

// Page-URL endpoint for the document viewers' lazy page loader
// (lib/hooks/use-lazy-pages). Upstream ships this route in its
// private tree; without it the viewers can only ever show the first
// page, whose URL arrives with the initial view payload, and every
// further page request 404s.
//
// Authorization accepts the first of:
//  1. viewId — a recorded view of this document (single-document
//     view, or a dataroom document view / a view inside the dataroom
//     that contains the document).
//  2. previewToken + linkId — a member preview session (Redis,
//     lib/auth/preview-auth) verified against the caller's own
//     NextAuth session, for a link that reaches this document.
//  3. A NextAuth session whose user belongs to the document's team
//     (members opening a document from inside the app).
// The page payload mirrors the member preview-pages route exactly.

const MAX_PAGES_PER_REQUEST = 50;

export default async function handle(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).end(`Method ${req.method} Not Allowed`);
  }

  const { viewId, previewToken, linkId, documentVersionId, pageNumbers } =
    req.body as {
      viewId?: string;
      previewToken?: string;
      linkId?: string;
      documentVersionId?: string;
      pageNumbers?: number[];
    };

  if (!documentVersionId || !pageNumbers || pageNumbers.length === 0) {
    return res
      .status(400)
      .json({ message: "documentVersionId and pageNumbers are required" });
  }

  if (pageNumbers.length > MAX_PAGES_PER_REQUEST) {
    return res.status(400).json({
      message: `Cannot request more than ${MAX_PAGES_PER_REQUEST} pages at once.`,
    });
  }

  try {
    const version = await prisma.documentVersion.findUnique({
      where: { id: documentVersionId },
      select: {
        id: true,
        documentId: true,
        document: { select: { teamId: true } },
      },
    });

    if (!version) {
      return res.status(404).json({ message: "Document version not found" });
    }

    let authorized = false;

    if (viewId) {
      const view = await prisma.view.findUnique({
        where: { id: viewId },
        select: { documentId: true, dataroomId: true, linkId: true },
      });

      if (view) {
        if (view.documentId === version.documentId) {
          authorized = true;
        } else if (view.dataroomId) {
          const membership = await prisma.dataroomDocument.findFirst({
            where: {
              dataroomId: view.dataroomId,
              documentId: version.documentId,
            },
            select: { id: true },
          });
          authorized = Boolean(membership);
        }
      }
    }

    const session = authorized
      ? null
      : await getServerSession(req, res, authOptions);

    if (!authorized && previewToken && linkId && session) {
      const previewSession = await verifyPreviewSession(
        previewToken,
        (session.user as CustomUser).id,
        linkId,
      );

      if (previewSession) {
        const link = await prisma.link.findUnique({
          where: { id: linkId },
          select: { documentId: true, dataroomId: true },
        });

        if (link?.documentId === version.documentId) {
          authorized = true;
        } else if (link?.dataroomId) {
          const membership = await prisma.dataroomDocument.findFirst({
            where: {
              dataroomId: link.dataroomId,
              documentId: version.documentId,
            },
            select: { id: true },
          });
          authorized = Boolean(membership);
        }
      }
    }

    if (!authorized && session) {
      const team = await prisma.team.findUnique({
        where: {
          id: version.document.teamId,
          users: { some: { userId: (session.user as CustomUser).id } },
        },
        select: { id: true },
      });
      authorized = Boolean(team);
    }

    if (!authorized) {
      return res.status(403).json({ message: "Access denied" });
    }

    const documentPages = await prisma.documentPage.findMany({
      where: {
        versionId: documentVersionId,
        pageNumber: { in: pageNumbers },
      },
      select: {
        file: true,
        storageType: true,
        pageNumber: true,
        pageLinks: true,
      },
    });

    const pagesWithUrls = await Promise.all(
      documentPages.map(async (page) => {
        const { storageType, pageLinks } = page;
        const signedLinks = await signPageLinks(pageLinks);
        return {
          pageNumber: page.pageNumber,
          file: await getFile({ data: page.file, type: storageType }),
          ...(signedLinks ? { pageLinks: signedLinks } : {}),
        };
      }),
    );

    return res.status(200).json({ pages: pagesWithUrls });
  } catch (error) {
    log({
      message: "Error fetching page URLs",
      type: "error",
      mention: true,
    });
    console.error(error);
    return res.status(500).json({ message: "Internal server error" });
  }
}
