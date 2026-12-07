// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Original
// implementation derived from observable call-site contracts in
// pages/api/teams/[teamId]/datarooms/[id]/apply-permissions.ts (explicit
// strategies) and the document-attach routes, which call
// onDataroomDocumentsAttached with the dataroom's stored defaults.
//
// Semantics, built on the fork's canonical permission writer
// (lib/dataroom/apply-permissions.ts) and the evaluator in
// lib/api/links/link-data.ts — for group-restricted links a document is
// accessible only when an access-control row grants canView/canDownload:
//
//   - INHERIT_FROM_PARENT: copy the containing folder's row for the
//     group; root-level documents (and folders without a row) fall back
//     to the dataroom's RootItemAccess setting via
//     resolveRootItemAccessFlags. A HIDDEN outcome is written as an
//     explicit non-granting row so that re-applying defaults also hides
//     documents that previously had a granting row.
//   - HIDDEN_BY_DEFAULT: write a non-granting row for every document.
//   - ASK_EVERY_TIME: write nothing; the permissions UI prompts instead.
//
// Writes run per target in "delta" mode: viewer groups write to
// ViewerGroupAccessControls, link permission groups write to
// PermissionGroupAccessControls.

import {
  DefaultPermissionStrategy,
  ItemType,
  RootItemAccess,
} from "@prisma/client";

import {
  type PermissionEntryInput,
  applyDataroomPermissions,
} from "@/lib/dataroom/apply-permissions";
import { resolveRootItemAccessFlags } from "@/lib/dataroom/root-item-access";
import prisma from "@/lib/prisma";

export type DataroomDocumentRef = {
  id: string;
  folderId: string | null;
};

type AccessFlags = { canView: boolean; canDownload: boolean };

const NO_ACCESS: AccessFlags = { canView: false, canDownload: false };

async function flagsForDocument(args: {
  strategy: DefaultPermissionStrategy;
  rootItemAccess: RootItemAccess;
  folderId: string | null;
  findFolderFlags: (
    folderId: string,
  ) => Promise<AccessFlags | null>;
}): Promise<AccessFlags | null> {
  const { strategy, rootItemAccess, folderId, findFolderFlags } = args;

  switch (strategy) {
    case DefaultPermissionStrategy.ASK_EVERY_TIME:
      return null;
    case DefaultPermissionStrategy.HIDDEN_BY_DEFAULT:
      return NO_ACCESS;
    case DefaultPermissionStrategy.INHERIT_FROM_PARENT: {
      if (folderId) {
        const inherited = await findFolderFlags(folderId);
        if (inherited) return inherited;
      }
      return resolveRootItemAccessFlags(rootItemAccess) ?? NO_ACCESS;
    }
    default: {
      const _exhaustive: never = strategy;
      throw new Error(`Unhandled permission strategy: ${_exhaustive}`);
    }
  }
}

async function buildEntries(args: {
  strategy: DefaultPermissionStrategy;
  rootItemAccess: RootItemAccess;
  dataroomDocuments: DataroomDocumentRef[];
  findFolderFlags: (folderId: string) => Promise<AccessFlags | null>;
}): Promise<PermissionEntryInput[]> {
  const entries: PermissionEntryInput[] = [];
  for (const doc of args.dataroomDocuments) {
    const flags = await flagsForDocument({
      strategy: args.strategy,
      rootItemAccess: args.rootItemAccess,
      folderId: doc.folderId,
      findFolderFlags: args.findFolderFlags,
    });
    if (!flags) continue;
    entries.push({
      itemId: doc.id,
      itemType: ItemType.DATAROOM_DOCUMENT,
      canView: flags.canView,
      canDownload: flags.canDownload,
    });
  }
  return entries;
}

export async function applyDataroomDocumentPermissionDefaults(args: {
  dataroomId: string;
  dataroomDocuments: DataroomDocumentRef[];
  groupStrategy: DefaultPermissionStrategy;
  groupRootItemAccess: RootItemAccess;
  linkStrategy: DefaultPermissionStrategy;
  linkRootItemAccess: RootItemAccess;
}): Promise<void> {
  const {
    dataroomId,
    dataroomDocuments,
    groupStrategy,
    groupRootItemAccess,
    linkStrategy,
    linkRootItemAccess,
  } = args;

  if (dataroomDocuments.length === 0) return;

  const [viewerGroups, permissionGroups] = await Promise.all([
    prisma.viewerGroup.findMany({
      where: { dataroomId },
      select: { id: true },
    }),
    prisma.permissionGroup.findMany({
      where: { dataroomId },
      select: { id: true },
    }),
  ]);

  for (const group of viewerGroups) {
    const entries = await buildEntries({
      strategy: groupStrategy,
      rootItemAccess: groupRootItemAccess,
      dataroomDocuments,
      findFolderFlags: async (folderId) => {
        const row = await prisma.viewerGroupAccessControls.findFirst({
          where: {
            groupId: group.id,
            itemId: folderId,
            itemType: ItemType.DATAROOM_FOLDER,
          },
          select: { canView: true, canDownload: true },
        });
        return row ?? null;
      },
    });
    if (entries.length === 0) continue;
    await applyDataroomPermissions({
      target: {
        table: "ViewerGroupAccessControls",
        resolveGroupId: async () => group.id,
      },
      dataroomId,
      entries,
      mode: "delta",
    });
  }

  for (const group of permissionGroups) {
    const entries = await buildEntries({
      strategy: linkStrategy,
      rootItemAccess: linkRootItemAccess,
      dataroomDocuments,
      findFolderFlags: async (folderId) => {
        const row = await prisma.permissionGroupAccessControls.findFirst({
          where: {
            groupId: group.id,
            itemId: folderId,
            itemType: ItemType.DATAROOM_FOLDER,
          },
          select: { canView: true, canDownload: true },
        });
        return row ?? null;
      },
    });
    if (entries.length === 0) continue;
    await applyDataroomPermissions({
      target: {
        table: "PermissionGroupAccessControls",
        resolveGroupId: async () => group.id,
      },
      dataroomId,
      entries,
      mode: "delta",
    });
  }
}

/**
 * Attach-time entry point used when documents are added to a dataroom:
 * reads the dataroom's stored permission defaults and applies them off
 * the request path via the caller's scheduler (waitUntil).
 */
export async function onDataroomDocumentsAttached(args: {
  dataroomId: string;
  dataroomDocuments: DataroomDocumentRef[];
  schedule: (promise: Promise<unknown>) => void;
}): Promise<void> {
  const dataroom = await prisma.dataroom.findUnique({
    where: { id: args.dataroomId },
    select: {
      defaultPermissionStrategy: true,
      defaultGroupPermissionStrategy: true,
      defaultRootItemAccess: true,
      defaultGroupRootItemAccess: true,
    },
  });
  if (!dataroom) return;

  args.schedule(
    applyDataroomDocumentPermissionDefaults({
      dataroomId: args.dataroomId,
      dataroomDocuments: args.dataroomDocuments,
      groupStrategy: dataroom.defaultGroupPermissionStrategy,
      groupRootItemAccess: dataroom.defaultGroupRootItemAccess,
      linkStrategy: dataroom.defaultPermissionStrategy,
      linkRootItemAccess: dataroom.defaultRootItemAccess,
    }),
  );
}
