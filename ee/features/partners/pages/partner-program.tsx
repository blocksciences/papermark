// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/partners.tsx (a default-exported page component).
//
// The partner/referral program is a hosted commercial feature and is not
// part of this self-hosted deployment.

export default function PartnerProgramPage() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6 text-center text-sm text-muted-foreground">
      The partner program is not available in this deployment.
    </div>
  );
}
