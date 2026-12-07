// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Behavior-neutral implementation derived from observable call-site contracts.
import { z } from "zod";

export type DataroomCardLayout = "GRID" | "LIST" | "COMPACT";
export type DataroomViewerHeaderStyle = "DEFAULT" | "SPLIT" | "NOTION";

// Viewer layout presets, derived from the preset -> field mapping that
// `applyLayoutPreset` implements in the branding pages. Any field
// combination that matches no preset exactly is "CUSTOM".
export type DataroomViewerLayoutPreset =
  | "STANDARD"
  | "STRICT"
  | "MODERN"
  | "NOTION"
  | "CUSTOM";

// The presets a user can pick from the layout cards (CUSTOM is derived,
// never picked).
export type DataroomLayoutCardId = Exclude<
  DataroomViewerLayoutPreset,
  "CUSTOM"
>;

export const DataroomCardLayoutSchema = z.enum(["GRID", "LIST", "COMPACT"]);
export const DataroomViewerHeaderStyleSchema = z.enum([
  "DEFAULT",
  "SPLIT",
  "NOTION",
]);
export const DataroomViewerLayoutPresetSchema = z.enum([
  "STANDARD",
  "STRICT",
  "MODERN",
  "NOTION",
  "CUSTOM",
]);

export const CARD_LAYOUT_OPTIONS: {
  value: DataroomCardLayout;
  label: string;
}[] = [
  { value: "GRID", label: "Grid" },
  { value: "LIST", label: "List" },
  { value: "COMPACT", label: "Compact" },
];

export function inferDataroomViewerLayoutPreset(input: {
  cardLayout: DataroomCardLayout;
  showFolderTree: boolean;
  hideFolderIconsInMain: boolean;
  viewerHeaderStyle: DataroomViewerHeaderStyle;
}): DataroomViewerLayoutPreset {
  const { cardLayout, showFolderTree, hideFolderIconsInMain, viewerHeaderStyle } =
    input;
  if (
    cardLayout === "LIST" &&
    showFolderTree === true &&
    viewerHeaderStyle === "DEFAULT" &&
    hideFolderIconsInMain === false
  ) {
    return "STANDARD";
  }
  if (
    cardLayout === "COMPACT" &&
    showFolderTree === false &&
    viewerHeaderStyle === "DEFAULT" &&
    hideFolderIconsInMain === true
  ) {
    return "STRICT";
  }
  if (
    cardLayout === "COMPACT" &&
    showFolderTree === false &&
    viewerHeaderStyle === "SPLIT" &&
    hideFolderIconsInMain === true
  ) {
    return "MODERN";
  }
  if (
    cardLayout === "GRID" &&
    showFolderTree === false &&
    viewerHeaderStyle === "NOTION" &&
    hideFolderIconsInMain === false
  ) {
    return "NOTION";
  }
  return "CUSTOM";
}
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
