import type { DataroomSession } from "@/lib/auth/dataroom-auth";
import prisma from "@/lib/prisma";
import {
  extractEmailDomain,
  normalizeGroupDomain,
} from "@/lib/utils/email-domain";
import { checkViewerEmailAccess } from "@/lib/utils/global-block-list";

import { RoomAccessError } from "./errors";
import { queueRoomEvent } from "./notifications";
import { type Flags, resolveItemPermissions } from "./permission-resolution";
import { assertRoomAgreement, assertRoomAvailable } from "./protections";
import type { RoomTree } from "./types";

export { RoomAccessError } from "./errors";

const hidden: Flags = { canView: false, canDownload: false };

async function load(linkId: string) {
  return prisma.link.findUnique({
    where: { id: linkId },
    include: {
      _count: { select: { viewerInvitations: { where: { status: "SENT" } } } },
      team: { select: { globalBlockList: true } },
      permissionGroup: { include: { accessControls: true } },
      dataroom: {
        include: {
          folders: { select: { id: true, parentId: true } },
          documents: { select: { id: true, documentId: true, folderId: true } },
          viewerGroups: {
            include: {
              members: { select: { viewerId: true } },
              accessControls: true,
            },
          },
        },
      },
    },
  });
}
type Policy = NonNullable<Awaited<ReturnType<typeof load>>>;
function managed(
  link: Policy | null,
): link is Policy & { dataroom: NonNullable<Policy["dataroom"]> } {
  return (
    !!link?.dataroom &&
    link.linkType === "DATAROOM_LINK" &&
    link.audienceType === "GENERAL" &&
    (!!link.dataroom.archivedAt ||
      !!link.enableWatermark ||
      !!link.enableAgreement ||
      !!link.enableNotification ||
      !!link.dataroom.viewerGroups.length ||
      !!link._count.viewerInvitations ||
      !!link.permissionGroupId ||
      !!link.allowList.length ||
      !!link.denyList.length)
  );
}
export async function isAccessControlledRoomLink(linkId: string) {
  const link = await load(linkId);
  return !!link?.dataroom?.archivedAt || managed(link);
}
function valid(link: Policy) {
  if (link.dataroom?.archivedAt)
    throw new RoomAccessError(404, "This room is no longer available.");
  if (
    link.isArchived ||
    link.deletedAt ||
    !link.dataroom ||
    link.dataroom.teamId !== link.teamId
  )
    throw new RoomAccessError(404, "Link is no longer available.");
  if (link.expiresAt && link.expiresAt < new Date())
    throw new RoomAccessError(404, "Link has expired.");
  if (link.dataroom.isFrozen)
    throw new RoomAccessError(403, "This data room has been closed.");
}
function groupsFor(link: Policy, viewerId: string | null, email: string) {
  const domain = extractEmailDomain(email);
  return link.dataroom!.viewerGroups.filter(
    (group) =>
      group.allowAll ||
      group.members.some((member) => member.viewerId === viewerId) ||
      (!!domain &&
        group.domains.some((entry) => normalizeGroupDomain(entry) === domain)),
  );
}
async function entry(link: Policy, email: string, notifyDenied = true) {
  valid(link);
  const normalized = email.trim().toLowerCase();
  const access = checkViewerEmailAccess({
    email: normalized || undefined,
    allowList: link.allowList,
    denyList: link.denyList,
    globalBlockList: link.team?.globalBlockList,
  });
  if (access.denied) {
    if (notifyDenied)
      queueRoomEvent({
        linkId: link.id,
        type: "BLOCKED_ACCESS",
        email: normalized,
      });
    throw new RoomAccessError(403, "Access refused for this email address.");
  }
  const viewer =
    normalized && link.teamId
      ? await prisma.viewer.findUnique({
          where: { teamId_email: { teamId: link.teamId, email: normalized } },
          select: { id: true },
        })
      : null;
  if (
    link.dataroom!.viewerGroups.length &&
    !groupsFor(link, viewer?.id ?? null, normalized).length &&
    !link.permissionGroupId
  ) {
    if (notifyDenied)
      queueRoomEvent({
        linkId: link.id,
        type: "BLOCKED_ACCESS",
        email: normalized,
      });
    throw new RoomAccessError(403, "This viewer has no room group access.");
  }
  return { email: normalized, viewerId: viewer?.id ?? null };
}
async function identity(link: Policy, session: DataroomSession) {
  if (
    session.linkId !== link.id ||
    session.dataroomId !== link.dataroomId ||
    !session.verified
  )
    throw new RoomAccessError(401, "Email verification required.");
  const view = await prisma.view.findFirst({
    where: { id: session.viewId, linkId: link.id, dataroomId: link.dataroomId },
    select: { viewerEmail: true, viewerId: true, verified: true },
  });
  if (!view?.viewerEmail || !view.verified)
    throw new RoomAccessError(401, "Request new access.");
  return entry(link, view.viewerEmail);
}
// Called before core OTP generation, including requests with an older verified session.
export async function assertRoomEntry(
  linkId: string,
  email: string | null | undefined,
  session: DataroomSession | null,
) {
  await assertRoomAvailable(linkId);
  const link = await load(linkId);
  if (!managed(link)) return false;
  if (session) await identity(link, session);
  else await entry(link, email ?? "");
  return true;
}
// Core session verification calls this on every use, including legacy file routes.
export async function roomSessionStillAllowed(session: DataroomSession) {
  await assertRoomAvailable(session.linkId);
  const link = await load(session.linkId);
  if (!managed(link)) return true;
  try {
    await identity(link, session);
    return true;
  } catch (error) {
    if (error instanceof RoomAccessError) return false;
    throw error;
  }
}
// Background reply eligibility is a policy check, not a visitor's blocked-access attempt.
export async function roomReplyAllowed(
  linkId: string,
  email: string,
  documentId?: string,
) {
  const link = await load(linkId);
  if (
    !link?.dataroom ||
    link.linkType !== "DATAROOM_LINK" ||
    link.audienceType !== "GENERAL"
  )
    return false;
  try {
    const who = await entry(link, email, false);
    await assertRoomAgreement(linkId, who.email);
    if (!documentId) return true;
    const assignment = link.dataroom.documents.find(
      (d) => d.documentId === documentId,
    );
    return (
      !!assignment &&
      !!permissions(link, who).documents.get(assignment.id)?.canView
    );
  } catch (error) {
    if (error instanceof RoomAccessError) return false;
    throw error;
  }
}
export function legacyBulkPath(url: string | undefined) {
  const path = (url ?? "").split("?")[0].replace(/\/$/, "");
  return (
    path.startsWith("/api/links/download/") &&
    path !== "/api/links/download/dataroom-document"
  );
}

function permissions(
  link: Policy,
  who: { email: string; viewerId: string | null },
) {
  const room = link.dataroom!;
  const selected = groupsFor(link, who.viewerId, who.email);
  const result = {
    folders: new Map<string, Flags>(),
    documents: new Map<string, Flags>(),
  };
  if (
    !room.viewerGroups.length ||
    (!selected.length && link.permissionGroupId)
  ) {
    for (const folder of room.folders)
      result.folders.set(folder.id, {
        canView: true,
        canDownload: !!link.allowDownload,
      });
    for (const document of room.documents)
      result.documents.set(document.id, {
        canView: true,
        canDownload: !!link.allowDownload,
      });
  } else {
    for (const group of selected) {
      const grant = resolveItemPermissions(
        room.folders,
        room.documents,
        group.accessControls,
        room.defaultGroupPermissionStrategy,
        room.defaultGroupRootItemAccess,
      );
      for (const type of ["folders", "documents"] as const)
        for (const [id, flags] of grant[type]) {
          const prior = result[type].get(id) ?? hidden;
          result[type].set(id, {
            canView: prior.canView || flags.canView,
            canDownload:
              !!link.allowDownload && (prior.canDownload || flags.canDownload),
          });
        }
    }
  }
  if (link.permissionGroupId) {
    const group = link.permissionGroup;
    const scoped =
      group && group.dataroomId === room.id && group.teamId === link.teamId
        ? resolveItemPermissions(
            room.folders,
            room.documents,
            group.accessControls,
            "HIDDEN_BY_DEFAULT",
            "HIDDEN",
          )
        : null;
    for (const type of ["folders", "documents"] as const)
      for (const [id, flags] of result[type]) {
        const ceiling = scoped?.[type].get(id) ?? hidden;
        result[type].set(id, {
          canView: flags.canView && ceiling.canView,
          canDownload:
            flags.canView &&
            ceiling.canView &&
            flags.canDownload &&
            ceiling.canDownload,
        });
      }
  }
  // A denied effective folder hides its entire subtree, including grants from other groups.
  const parents = new Map(
    room.folders.map((folder) => [folder.id, folder.parentId]),
  );
  function ancestorsVisible(
    parent: string | null,
    seen = new Set<string>(),
  ): boolean {
    if (!parent) return true;
    if (seen.has(parent) || !result.folders.get(parent)?.canView) return false;
    seen.add(parent);
    return ancestorsVisible(parents.get(parent) ?? null, seen);
  }
  for (const folder of room.folders)
    if (!ancestorsVisible(folder.parentId))
      result.folders.set(folder.id, hidden);
  for (const document of room.documents)
    if (!ancestorsVisible(document.folderId))
      result.documents.set(document.id, hidden);
  return result;
}
export async function filterRoomTree(
  tree: RoomTree,
  linkId: string,
  session: DataroomSession,
): Promise<RoomTree> {
  const link = await load(linkId);
  if (!managed(link)) return tree;
  const rights = permissions(link, await identity(link, session));
  return {
    folders: tree.folders.filter(
      (folder) => rights.folders.get(folder.id)?.canView,
    ),
    documents: tree.documents
      .filter((doc) => rights.documents.get(doc.id)?.canView)
      .map((doc) => ({
        ...doc,
        canDownload: rights.documents.get(doc.id)!.canDownload,
      })),
  };
}
export async function assertRoomFileAccess(
  linkId: string,
  session: DataroomSession,
  documentId: string,
  action: "view" | "download" = "view",
) {
  await assertRoomAvailable(linkId);
  const link = await load(linkId);
  if (!managed(link)) return null;
  const who = await identity(link, session);
  await assertRoomAgreement(linkId, who.email);
  const assignment = link.dataroom.documents.find(
    (doc) => doc.documentId === documentId,
  );
  const flags = assignment
    ? permissions(link, who).documents.get(assignment.id)
    : null;
  if (!flags?.canView || (action === "download" && !flags.canDownload)) {
    queueRoomEvent({
      linkId,
      type: "BLOCKED_ACCESS",
      email: who.email,
      documentId,
    });
    throw new RoomAccessError(
      403,
      action === "download"
        ? "Download permission required."
        : "Document view permission required.",
    );
  }
  const original =
    !link.permissionGroupId ||
    !!link.permissionGroup?.accessControls.find(
      (row) =>
        row.itemType === "DATAROOM_DOCUMENT" && row.itemId === assignment?.id,
    )?.canDownloadOriginal;
  return { ...flags, canDownloadOriginal: original };
}
// Only the core OTP handler calls this form, after deriving verified identity itself.
export async function assertVerifiedRoomFileAccess(
  linkId: string,
  email: string | null | undefined,
  verified: boolean,
  documentId: string,
) {
  await assertRoomAvailable(linkId);
  const link = await load(linkId);
  if (!managed(link)) return null;
  if (!verified) throw new RoomAccessError(401, "Email verification required.");
  const who = await entry(link, email ?? "");
  await assertRoomAgreement(linkId, who.email);
  const assignment = link.dataroom.documents.find(
    (doc) => doc.documentId === documentId,
  );
  const flags = assignment
    ? permissions(link, who).documents.get(assignment.id)
    : null;
  if (!flags?.canView) {
    queueRoomEvent({
      linkId,
      type: "BLOCKED_ACCESS",
      email: who.email,
      documentId,
    });
    throw new RoomAccessError(403, "Document view permission required.");
  }
  return flags;
}
