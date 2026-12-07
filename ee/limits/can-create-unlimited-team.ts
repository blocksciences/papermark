// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/api/teams/index.ts.
//
// This deployment is self-hosted and single-operator, so team creation is
// not gated by a hosted-plan entitlement check: every signed-in user may
// provision teams, which are created on the unlimited limits profile.

export async function canCreateUnlimitedTeam(
  _userId: string,
): Promise<boolean> {
  return true;
}
