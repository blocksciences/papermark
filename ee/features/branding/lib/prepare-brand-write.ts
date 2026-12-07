// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Original
// implementation derived from observable call-site contracts in
// pages/api/teams/[teamId]/brands/index.ts and
// pages/api/teams/[teamId]/brands/[brandId]/index.ts: validate and
// normalize an untrusted request body into the exact set of Brand fields
// that may be written, or fail with an HTTP-ready error payload.

export type PreparedBrandData = {
  name?: string;
  logo?: string | null;
  hideLogo?: boolean;
  banner?: string | null;
  brandColor?: string | null;
  accentColor?: string | null;
  accentButtonColor?: string | null;
  applyAccentColorToDataroomView?: boolean;
  welcomeMessage?: string | null;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  privacyPolicyUrl?: string | null;
  cardLayout?: string;
  showFolderTree?: boolean;
  viewerLayoutPreset?: string;
  viewerHeaderStyle?: string;
  hideFolderIconsInMain?: boolean;
  customLinkPreviewEnabled?: boolean;
  linkPreviewTitle?: string | null;
  linkPreviewDescription?: string | null;
  linkPreviewImage?: string | null;
  linkPreviewFavicon?: string | null;
  defaultLanguage?: string;
};

export type PrepareBrandWriteResult =
  | { ok: true; data: PreparedBrandData }
  | {
      ok: false;
      status: number;
      message: string;
      errors: Record<string, string[]>;
    };

const STRING_FIELDS = [
  "name",
  "cardLayout",
  "viewerLayoutPreset",
  "viewerHeaderStyle",
  "defaultLanguage",
] as const;

const NULLABLE_STRING_FIELDS = [
  "logo",
  "banner",
  "brandColor",
  "accentColor",
  "accentButtonColor",
  "welcomeMessage",
  "ctaLabel",
  "ctaUrl",
  "privacyPolicyUrl",
  "linkPreviewTitle",
  "linkPreviewDescription",
  "linkPreviewImage",
  "linkPreviewFavicon",
] as const;

const BOOLEAN_FIELDS = [
  "hideLogo",
  "applyAccentColorToDataroomView",
  "showFolderTree",
  "hideFolderIconsInMain",
  "customLinkPreviewEnabled",
] as const;

export async function prepareBrandWrite(args: {
  body: unknown;
  teamId: string;
  plan: string;
  nameRequired?: boolean;
}): Promise<PrepareBrandWriteResult> {
  const { body, nameRequired = false } = args;

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return {
      ok: false,
      status: 400,
      message: "Invalid request body",
      errors: { body: ["Expected a JSON object"] },
    };
  }

  const input = body as Record<string, unknown>;
  const data: PreparedBrandData = {};
  const errors: Record<string, string[]> = {};

  for (const field of STRING_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      errors[field] = ["Must be a string"];
      continue;
    }
    data[field] = value;
  }

  for (const field of NULLABLE_STRING_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    if (value !== null && typeof value !== "string") {
      errors[field] = ["Must be a string or null"];
      continue;
    }
    data[field] = value;
  }

  for (const field of BOOLEAN_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== "boolean") {
      errors[field] = ["Must be a boolean"];
      continue;
    }
    data[field] = value;
  }

  if (nameRequired && (!data.name || data.name.trim().length === 0)) {
    errors.name = ["Name is required"];
  }

  if (Object.keys(errors).length > 0) {
    return {
      ok: false,
      status: 400,
      message: "Invalid brand data",
      errors,
    };
  }

  return { ok: true, data };
}
