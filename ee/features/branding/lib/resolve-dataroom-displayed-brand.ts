// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Implemented from observable call-site contracts in lib/api/links/link-data.ts.
export function inheritsTeamBrand(args: {
  linkBrandId?: string | null;
  dataroomBrandId?: string | null;
  hasDataroomBrand: boolean;
}): boolean {
  if (args.linkBrandId) return false;
  if (args.dataroomBrandId && args.hasDataroomBrand) return false;
  return true;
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
