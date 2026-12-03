export type Flags = { canView: boolean; canDownload: boolean };
const hidden: Flags = { canView: false, canDownload: false };

export type Control = {
  itemId: string;
  itemType: string;
  canView: boolean;
  canDownload: boolean;
};
export function resolveItemPermissions(
  folders: { id: string; parentId: string | null }[],
  documents: { id: string; folderId: string | null }[],
  controls: Control[],
  strategy: string,
  rootAccess: string,
) {
  const rows = new Map(
    controls.map((row) => [row.itemType + ":" + row.itemId, row]),
  );
  const folderMap = new Map(folders.map((folder) => [folder.id, folder]));
  const resolved = new Map<string, Flags>();
  const root: Flags = {
    canView: rootAccess !== "HIDDEN",
    canDownload: rootAccess === "VIEW_AND_DOWNLOAD",
  };
  function folderFlags(id: string, seen = new Set<string>()): Flags {
    if (resolved.has(id)) return resolved.get(id)!;
    const folder = folderMap.get(id);
    if (!folder || seen.has(id)) return hidden;
    const next = new Set(seen);
    next.add(id);
    const parent = folder.parentId ? folderFlags(folder.parentId, next) : root;
    const row = rows.get("DATAROOM_FOLDER:" + id);
    const own = row ?? (strategy === "INHERIT_FROM_PARENT" ? parent : hidden);
    const flags = {
      canView: own.canView && (!folder.parentId || parent.canView),
      canDownload:
        own.canView && own.canDownload && (!folder.parentId || parent.canView),
    };
    resolved.set(id, flags);
    return flags;
  }
  for (const folder of folders) folderFlags(folder.id);
  const documentFlags = new Map<string, Flags>();
  for (const document of documents) {
    const parent = document.folderId ? folderFlags(document.folderId) : root;
    const row = rows.get("DATAROOM_DOCUMENT:" + document.id);
    const own = row ?? (strategy === "INHERIT_FROM_PARENT" ? parent : hidden);
    documentFlags.set(document.id, {
      canView: own.canView && (!document.folderId || parent.canView),
      canDownload:
        own.canView &&
        own.canDownload &&
        (!document.folderId || parent.canView),
    });
  }
  return { folders: resolved, documents: documentFlags };
}
