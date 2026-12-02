// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Behavior-neutral implementation derived from observable call-site contracts.
export type DataroomCardLayout = "GRID" | "LIST" | "COMPACT";
export type DataroomViewerHeaderStyle = "DEFAULT" | "SPLIT" | "NOTION";
export type Brand = {
  logo?: string | null;
  hideLogo?: boolean | null;
  brandColor?: string | null;
  banner?: string | null;
  viewerHeaderStyle?: string | null;
  [key: string]: unknown;
};
export function asDataroomCardLayout(value?: string | null): DataroomCardLayout {
  return value === "LIST" || value === "COMPACT" ? value : "GRID";
}
export function asDataroomViewerHeaderStyle(value?: string | null): DataroomViewerHeaderStyle {
  return value === "SPLIT" || value === "NOTION" ? value : "DEFAULT";
}
