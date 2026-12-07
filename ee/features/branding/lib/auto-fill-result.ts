// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in
// pages/branding.tsx and pages/datarooms/[id]/branding/index.tsx, which
// read `logo`, `banner`, `brandColor`, `accentColor` and
// `accentButtonColor` off the auto-fill lookup response.

/** Toast shown when an auto-fill lookup returns no usable brand assets. */
export const AUTO_FILL_NOT_FOUND_MESSAGE =
  "We couldn't find a logo or brand colors for that website. Try a different URL or add your branding manually.";

export type AutoFillResultLike = {
  logo?: string | null;
  banner?: string | null;
  brandColor?: string | null;
  accentColor?: string | null;
  accentButtonColor?: string | null;
};

function hasValue(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Whether an auto-fill lookup produced at least one usable brand asset.
 * The banner only counts when the caller allows banner auto-fill
 * (`allowBanner`), matching how the pages gate applying it.
 */
export function autoFillHasBrandAssets(
  result: AutoFillResultLike | null | undefined,
  options?: { allowBanner?: boolean },
): boolean {
  if (!result) return false;
  if (
    hasValue(result.logo) ||
    hasValue(result.brandColor) ||
    hasValue(result.accentColor) ||
    hasValue(result.accentButtonColor)
  ) {
    return true;
  }
  if (options?.allowBanner && hasValue(result.banner)) {
    return true;
  }
  return false;
}
