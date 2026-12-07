// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in
// components/links/link-sheet/link-options.tsx,
// components/welcome/containers/onboarding-link-options.tsx and the link
// preset pages under pages/settings/presets/.
//
// The confidential-view link option is an EE feature that has not been
// rebuilt for this deployment, so the section renders nothing; the
// viewer-side overlay stub already renders nothing as well.

export type ConfidentialViewSectionProps = {
  // The link form state object and its setter, owned by the caller.
  data: any;
  setData: any;
  isAllowed?: boolean;
  handleUpgradeStateChange?: (options: any) => void;
};

export default function ConfidentialViewSection(
  _props: ConfidentialViewSectionProps,
) {
  return null;
}
