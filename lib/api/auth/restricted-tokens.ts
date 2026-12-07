// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Original
// implementation derived from observable call-site contracts in
// pages/api/teams/[teamId]/tokens/index.ts and
// pages/api/teams/[teamId]/remove-teammate.ts, plus the RestrictedToken
// model notes in prisma/schema/schema.prisma: subjectType is validated in
// app code via Zod; "user" keys are revoked when the owner loses team
// access, "machine" keys stay team-scoped.

import { z } from "zod";

import prisma from "@/lib/prisma";

export const RestrictedTokenSubjectTypeSchema = z.enum(["user", "machine"]);

export type RestrictedTokenSubjectType = z.infer<
  typeof RestrictedTokenSubjectTypeSchema
>;

/**
 * Normalize a stored subjectType value for display/API output. Anything
 * that is not recognizably "machine" is treated as a user key, matching
 * the schema default.
 */
export function parseRestrictedTokenSubjectType(
  value: string | null | undefined,
): RestrictedTokenSubjectType {
  return value?.trim().toLowerCase() === "machine" ? "machine" : "user";
}

/**
 * Revoke every user-bound restricted token the given user holds in the
 * team (machine keys are team-scoped and survive). Returns the bare
 * Prisma operation so callers can include it in a $transaction batch,
 * as remove-teammate does.
 */
export function revokeUserBoundTeamTokens(userId: string, teamId: string) {
  return prisma.restrictedToken.deleteMany({
    where: { userId, teamId, subjectType: "user" },
  });
}
