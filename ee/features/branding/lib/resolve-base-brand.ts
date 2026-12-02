// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Implemented from observable call-site contracts in lib/api/links/link-data.ts.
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
