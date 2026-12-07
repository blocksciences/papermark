// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Original
// implementation derived from the observable call-site contract in
// pages/api/file/tus-viewer/[[...file]].ts and the TaskAssignment model in
// prisma/schema/dataroom.prisma (exactly one of viewerId / groupId /
// linkId / email is set per assignment row).

/** The subset of a TaskAssignment row the upload gate selects. */
export type TaskAssignmentLike = {
  viewerId?: string | null;
  groupId?: string | null;
  linkId?: string | null;
  email?: string | null;
};

/** Identity of the viewer attempting an upload. */
export type ViewerAssignmentIdentity = {
  viewerId?: string | null;
  email?: string | null;
  linkId?: string | null;
  groupIds?: ReadonlySet<string>;
};

/**
 * Whether `viewer` is an assignee of a request-list task. A viewer matches
 * when any assignment row names them directly (viewerId), names their
 * verified email (case-insensitive), names the link they arrived through,
 * or names one of the viewer groups they belong to. A task with no
 * assignments has no assignees, so nobody is assigned.
 */
export function isViewerAssigned(
  assignments: readonly TaskAssignmentLike[] | null | undefined,
  viewer: ViewerAssignmentIdentity,
): boolean {
  if (!assignments || assignments.length === 0) {
    return false;
  }

  const viewerEmail = viewer.email?.trim().toLowerCase() || null;

  return assignments.some((assignment) => {
    if (assignment.viewerId && viewer.viewerId) {
      if (assignment.viewerId === viewer.viewerId) return true;
    }
    if (assignment.email && viewerEmail) {
      if (assignment.email.trim().toLowerCase() === viewerEmail) return true;
    }
    if (assignment.linkId && viewer.linkId) {
      if (assignment.linkId === viewer.linkId) return true;
    }
    if (assignment.groupId && viewer.groupIds) {
      if (viewer.groupIds.has(assignment.groupId)) return true;
    }
    return false;
  });
}
