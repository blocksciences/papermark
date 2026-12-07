// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/branding.tsx.
//
// The multi-brand switcher UI is an EE surface that has not been rebuilt
// for this deployment, so the component renders nothing; single-brand
// editing on the same page is unaffected. The draft-brand sentinel and the
// next-name helper are implemented for real because page logic depends on
// them.

import type { Brand } from "@prisma/client";

/** Sentinel selection id for a not-yet-saved brand draft. */
export const DRAFT_TEAM_BRAND_ID = "__draft_team_brand__";

/** First unused `Brand N` name for a new team brand. */
export function nextTeamBrandName(
  brands: ReadonlyArray<{ name: string }>,
): string {
  const taken = new Set(brands.map((brand) => brand.name));
  let n = brands.length + 1;
  while (taken.has(`Brand ${n}`)) {
    n += 1;
  }
  return `Brand ${n}`;
}

export type TeamBrandSwitcherProps = {
  brands: Brand[];
  selectedBrandId: string | null;
  defaultBrandId: string | null;
  brandName: string;
  onBrandNameChange: (name: string) => void;
  onSelect: (brandId: string | null) => void;
  onCreate: () => void;
  onSetDefault: () => void;
  onDelete: () => void;
  disabled?: boolean;
};

export function TeamBrandSwitcher(_props: TeamBrandSwitcherProps) {
  return null;
}
