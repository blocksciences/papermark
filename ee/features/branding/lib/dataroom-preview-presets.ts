// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/room_ppreview_demo.tsx: a fixed sample dataset ("Example Data
// Room") used to render the branding preview without a real team or
// dataroom. Folder rows carry the full DataroomFolder shape; document rows
// carry the fields the preview maps into DocumentCard / ViewFolderTree.

import type { DataroomFolder } from "@prisma/client";

export type DataroomPreviewVersion = {
  id: string;
  type: string;
  versionNumber: number;
  hasPages: boolean;
  isVertical: boolean;
  updatedAt: Date;
  fileSize?: number | bigint | null;
};

export type DataroomPreviewDocument = {
  id: string;
  name: string;
  dataroomDocumentId: string;
  folderName: string | null;
  downloadOnly: boolean;
  canDownload: boolean;
  hierarchicalIndex: string | null;
  versions: DataroomPreviewVersion[];
};

export type DataroomPreviewDataset = {
  folders: DataroomFolder[];
  documents: DataroomPreviewDocument[];
};

const NOW = new Date("2026-01-15T12:00:00.000Z");

function previewFolder(
  partial: Pick<DataroomFolder, "id" | "name" | "path" | "parentId"> &
    Partial<DataroomFolder>,
): DataroomFolder {
  return {
    icon: null,
    color: null,
    dataroomId: "preview-dataroom",
    orderIndex: null,
    hierarchicalIndex: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...partial,
  };
}

function previewVersion(
  id: string,
  type: string,
  fileSize: number,
): DataroomPreviewVersion {
  return {
    id,
    type,
    versionNumber: 1,
    hasPages: type === "pdf",
    isVertical: false,
    updatedAt: NOW,
    fileSize,
  };
}

export function getDataroomPreviewDataset(): DataroomPreviewDataset {
  const folders: DataroomFolder[] = [
    previewFolder({
      id: "preview-folder-financials",
      name: "Financials",
      path: "/Financials",
      parentId: null,
      orderIndex: 0,
      hierarchicalIndex: "1",
    }),
    previewFolder({
      id: "preview-folder-legal",
      name: "Legal",
      path: "/Legal",
      parentId: null,
      orderIndex: 1,
      hierarchicalIndex: "2",
    }),
  ];

  const documents: DataroomPreviewDocument[] = [
    {
      id: "preview-doc-pitch",
      name: "Company Overview.pdf",
      dataroomDocumentId: "preview-ddoc-pitch",
      folderName: null,
      downloadOnly: false,
      canDownload: true,
      hierarchicalIndex: "1",
      versions: [previewVersion("preview-ver-pitch", "pdf", 2_400_000)],
    },
    {
      id: "preview-doc-model",
      name: "Financial Model.xlsx",
      dataroomDocumentId: "preview-ddoc-model",
      folderName: "Financials",
      downloadOnly: false,
      canDownload: true,
      hierarchicalIndex: "2",
      versions: [previewVersion("preview-ver-model", "xlsx", 860_000)],
    },
    {
      id: "preview-doc-term-sheet",
      name: "Term Sheet.pdf",
      dataroomDocumentId: "preview-ddoc-term-sheet",
      folderName: "Legal",
      downloadOnly: false,
      canDownload: false,
      hierarchicalIndex: "3",
      versions: [previewVersion("preview-ver-term-sheet", "pdf", 320_000)],
    },
  ];

  return { folders, documents };
}
