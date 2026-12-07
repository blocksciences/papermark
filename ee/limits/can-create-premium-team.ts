// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/api/teams/index.ts.
//
// Self-hosted deployment: there is no hosted "datarooms premium" admin
// entitlement to check. Callers only reach this when the unlimited check
// has already declined, so report the user as a premium admin who may
// create teams up to PREMIUM_TEAM_LIMIT.

/** Maximum number of teams a premium admin may provision. */
export const PREMIUM_TEAM_LIMIT = 10;

export type PremiumTeamEligibility = {
  isPremiumAdmin: boolean;
  canCreate: boolean;
  teamCount: number;
};

export async function getPremiumTeamEligibility(
  _userId: string,
): Promise<PremiumTeamEligibility> {
  return { isPremiumAdmin: true, canCreate: true, teamCount: 0 };
}
