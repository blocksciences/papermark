// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Implemented from observable call-site contracts in lib/api/links/link-data.ts.

// Sentinel select value meaning "use the dataroom's own custom brand"
// (stored as a null brandId). Chosen so it can never collide with a real
// brand id. Used by components/links/link-sheet/brand-section.tsx and
// pages/datarooms/[id]/branding/index.tsx (added 2026-12-07).
export const CUSTOM_DATAROOM_BRAND = "__custom_dataroom_brand__";
export const CUSTOM_DATAROOM_BRAND_LABEL = "Custom dataroom brand";

export function inheritsTeamBrand(args: {
  linkBrandId?: string | null;
  dataroomBrandId?: string | null;
  hasDataroomBrand: boolean;
}): boolean {
  // A link-level brand override is resolved as the base brand by the
  // caller (resolveBaseBrand), so it is returned as-is; keep the
  // historical behavior for that case.
  if (args.linkBrandId) return false;
  // A dataroom that names a team brand uses that brand, even when a
  // stale custom-brand row lingers from an earlier save.
  if (args.dataroomBrandId) return true;
  // Null brandId is the "Custom dataroom brand" sentinel (see
  // CUSTOM_DATAROOM_BRAND): when a custom-brand row exists it is the
  // displayed brand — inheriting the team brand here discards the
  // logo/banner/colors the owner saved on the dataroom branding page.
  // With no custom row, fall back to the team's default brand.
  return !args.hasDataroomBrand;
}

export function resolveDisplayedDataroomBrand(args: {
  dataroomBrand?: unknown;
  teamBrand?: unknown;
  inheritTeamBrand: boolean;
}) {
  if (args.inheritTeamBrand || !args.dataroomBrand) {
    return (args.teamBrand ?? args.dataroomBrand ?? null) as any;
  }
  return args.dataroomBrand as any;
}
