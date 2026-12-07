// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in
// components/layouts/mobile-header.tsx and components/sidebar/nav-user.tsx.
//
// The partner/referral program is a hosted commercial feature and is not
// part of this self-hosted deployment, so referral entry points stay
// hidden.

export function isReferralsEnabled(): boolean {
  return false;
}
