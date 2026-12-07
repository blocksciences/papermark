// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/datarooms/[id]/settings/index.tsx.
//
// The request-list settings UI is an EE feature that has not been rebuilt
// for this deployment, so the card renders nothing.

export type RequestListSettingsCardProps = {
  dataroomId: string;
  teamId: string;
  requestListEnabled: boolean;
};

export function RequestListSettingsCard(
  _props: RequestListSettingsCardProps,
) {
  return null;
}
