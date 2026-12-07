// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Implemented from observable call-site contracts in lib/api/links/link-data.ts.
import { Prisma, type Brand } from "@prisma/client";

import prisma from "@/lib/prisma";

export const teamBrandViewerSelect = {
  id: true, logo: true, hideLogo: true, banner: true, brandColor: true,
  accentColor: true, accentButtonColor: true, applyAccentColorToDataroomView: true,
  welcomeMessage: true, ctaLabel: true, ctaUrl: true, privacyPolicyUrl: true,
  cardLayout: true, showFolderTree: true, viewerLayoutPreset: true,
  viewerHeaderStyle: true, hideFolderIconsInMain: true, defaultLanguage: true,
  name: true, teamId: true,
} as const;

export const teamBrandOgSelect = {
  id: true, logo: true, name: true, brandColor: true,
  customLinkPreviewEnabled: true, linkPreviewTitle: true,
  linkPreviewDescription: true, linkPreviewImage: true, linkPreviewFavicon: true,
} as const;

export const teamBrandWorkflowSelect = teamBrandViewerSelect;

export async function resolveBaseBrand(args: {
  teamId: string;
  linkBrandId?: string | null;
  dataroomBrandId?: string | null;
  select: Record<string, true>;
}) {
  const brandId = args.linkBrandId ?? args.dataroomBrandId ?? null;
  if (brandId) {
    const brand = await prisma.brand.findUnique({ where: { id: brandId }, select: args.select as any });
    if (brand) return brand;
  }
  const team = await prisma.team.findUnique({
    where: { id: args.teamId },
    select: { defaultBrand: { select: args.select as any } },
  });
  if (team?.defaultBrand) return team.defaultBrand;
  return prisma.brand.findFirst({ where: { teamId: args.teamId }, select: args.select as any });
}

// --- Default-brand helpers (added 2026-12-07, same clean-room basis) ---
// Contracts observed in pages/api/teams/[teamId]/branding.ts,
// pages/api/links/index.ts, pages/api/links/[id]/index.ts and the
// dataroom creation routes.

/**
 * The team's default brand: the brand named by Team.defaultBrandId when
 * it still exists, otherwise the team's earliest brand, otherwise null.
 */
export async function findDefaultBrand(
  teamId: string,
): Promise<Brand | null> {
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { defaultBrandId: true },
  });
  if (team?.defaultBrandId) {
    const brand = await prisma.brand.findFirst({
      where: { id: team.defaultBrandId, teamId },
    });
    if (brand) return brand;
  }
  return prisma.brand.findFirst({
    where: { teamId },
    orderBy: { createdAt: "asc" },
  });
}

/** Id of the team's default brand (see findDefaultBrand), or null. */
export async function resolveDefaultBrandId(
  teamId: string,
): Promise<string | null> {
  const brand = await findDefaultBrand(teamId);
  return brand?.id ?? null;
}

/**
 * Validate that a brand id belongs to the team before it is stored on a
 * link or dataroom. Returns the id when owned, null otherwise (including
 * for null/undefined input).
 */
export async function resolveOwnedBrandId(
  teamId: string,
  brandId: string | null | undefined,
): Promise<string | null> {
  if (!brandId) return null;
  const brand = await prisma.brand.findFirst({
    where: { id: brandId, teamId },
    select: { id: true },
  });
  return brand?.id ?? null;
}

/**
 * Create-or-update the team's default brand: updates the current default
 * brand when one exists, otherwise creates it and points
 * Team.defaultBrandId at the new row.
 */
export async function persistDefaultBrand(args: {
  teamId: string;
  create: Prisma.BrandUncheckedCreateInput;
  update: Prisma.BrandUpdateInput;
}): Promise<Brand> {
  const existing = await findDefaultBrand(args.teamId);
  if (existing) {
    return prisma.brand.update({
      where: { id: existing.id },
      data: args.update,
    });
  }
  const created = await prisma.brand.create({ data: args.create });
  await prisma.team.update({
    where: { id: args.teamId },
    data: { defaultBrandId: created.id },
  });
  return created;
}
