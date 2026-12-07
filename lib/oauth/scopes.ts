// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Original
// implementation derived from observable call-site contracts in
// components/tokens/scopes.ts (which defines the resource/action matrix
// these scope strings are built from) and
// pages/api/teams/[teamId]/tokens/index.ts (which validates token scopes
// against these lists).

/** Preset scopes: a single value that stands for a whole access level. */
export const PRESET_SCOPES = ["apis.all", "apis.read"] as const;

/**
 * Granular per-resource scopes, in `<resource>.<action>` form. Write
 * implies read (see buildScopesList in components/tokens/scopes.ts).
 * Resources with no write action in the matrix (analytics, visitors)
 * only carry a read scope.
 */
export const GRANULAR_SCOPES = [
  "documents.read",
  "documents.write",
  "links.read",
  "links.write",
  "datarooms.read",
  "datarooms.write",
  "analytics.read",
  "visitors.read",
] as const;

export type PresetScope = (typeof PRESET_SCOPES)[number];
export type GranularScope = (typeof GRANULAR_SCOPES)[number];
export type TokenScope = PresetScope | GranularScope;
