export type RoomFolder = {
  id: string;
  name: string;
  parentId: string | null;
  path: string;
  orderIndex: number | null;
};
export type RoomDocument = {
  id: string;
  canDownload?: boolean;
  folderId: string | null;
  orderIndex: number | null;
  document: {
    id: string;
    name: string;
    type: string | null;
    versions: { id: string; type: string | null; hasPages: boolean }[];
  };
};
export type RoomTree = { folders: RoomFolder[]; documents: RoomDocument[] };
export type RoomLink = {
  id: string;
  expiresAt: string | null;
  emailAuthenticated: boolean;
  isArchived?: boolean;
};
export type ManagedRoom = RoomTree & {
  id: string;
  name: string;
  teamId: string;
  archivedAt?: string | null;
  canArchive?: boolean;
  availableDocuments: { id: string; name: string; type: string | null }[];
  links: RoomLink[];
};
export type SharedRoom = Partial<RoomTree> & {
  linkId: string;
  dataroomId: string;
  verificationRequired?: boolean;
  emailAuthenticated?: boolean;
  name?: string;
  email?: string | null;
  viewId?: string;
  verified?: boolean;
  /** The room's displayed brand (logo, banner, colors), resolved the same
   * way as the core viewer. Null when no brand is saved. */
  brand?: {
    logo: string | null;
    hideLogo: boolean;
    banner: string | null;
    brandColor: string | null;
    accentColor: string | null;
    accentButtonColor: string | null;
    applyAccentColorToDataroomView: boolean;
  } | null;
  agreementRequired?: boolean;
  agreement?: {
    id: string;
    name: string;
    content: string;
    contentType: string;
    requireName: boolean;
  };
};
export type TreeItem = {
  id: string;
  type: "folder" | "document";
  orderIndex: number | null;
};
export function roomItems(tree: RoomTree, parentId: string | null): TreeItem[] {
  return [
    ...tree.folders
      .filter((f) => f.parentId === parentId)
      .map((f) => ({
        id: f.id,
        type: "folder" as const,
        orderIndex: f.orderIndex,
      })),
    ...tree.documents
      .filter((d) => d.folderId === parentId)
      .map((d) => ({
        id: d.id,
        type: "document" as const,
        orderIndex: d.orderIndex,
      })),
  ].sort(
    (a, b) =>
      (a.orderIndex ?? Number.MAX_SAFE_INTEGER) -
        (b.orderIndex ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id),
  );
}
