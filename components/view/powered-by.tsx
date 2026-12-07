// De-branded for this self-hosted deployment: upstream renders a
// "Share docs via Papermark" badge on viewer pages when a link has
// the banner enabled. The badge is never shown here; the component
// keeps its upstream signature so call sites are unchanged.

export const PoweredBy = ({ linkId }: { linkId: string }) => {
  void linkId;
  return null;
};
