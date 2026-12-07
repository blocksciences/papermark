// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in
// components/sidebar/dataroom-sidebar.tsx,
// components/layouts/mobile-dataroom-more-menu.tsx and
// pages/datarooms/[id]/settings/index.tsx.
//
// The request-list UI is an EE feature that has not been rebuilt for this
// deployment, so the feature reports as disabled and its navigation entry
// points stay hidden. (Upload assignment checks are unaffected: they call
// isViewerAssigned directly.)

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function useRequestListFeatureEnabled(): boolean {
  return false;
}
