// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Original
// implementation derived from the observable call-site contract in
// pages/api/teams/[teamId]/datarooms/[id]/branding.ts: persist the
// dataroom's own DataroomBrand row (creating it on first save) and clear
// the inherited team-brand reference (Dataroom.brandId) so the dedicated
// row is the one the viewer resolves.

import type { DataroomBrand } from "@prisma/client";

import prisma from "@/lib/prisma";

export type DataroomBrandWriteData = {
  logo?: string | null;
  hideLogo?: boolean | null;
  banner?: string | null;
  brandColor?: string | null;
  accentColor?: string | null;
  accentButtonColor?: string | null;
  applyAccentColorToDataroomView?: boolean;
  welcomeMessage?: string | null;
  cardLayout?: string;
  showFolderTree?: boolean;
  viewerLayoutPreset?: string;
  viewerHeaderStyle?: string;
  hideFolderIconsInMain?: boolean;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  customLinkPreviewEnabled?: boolean;
  linkPreviewTitle?: string | null;
  linkPreviewDescription?: string | null;
  linkPreviewImage?: string | null;
  linkPreviewFavicon?: string | null;
  defaultLanguage?: string;
};

export async function upsertDataroomBrandAndClearInherited(args: {
  dataroomId: string;
  teamId: string;
  data: DataroomBrandWriteData;
}): Promise<DataroomBrand> {
  const { dataroomId, teamId, data } = args;

  const dataroom = await prisma.dataroom.findFirst({
    where: { id: dataroomId, teamId },
    select: { id: true },
  });
  if (!dataroom) {
    throw new Error("Dataroom not found");
  }

  const [brand] = await prisma.$transaction([
    prisma.dataroomBrand.upsert({
      where: { dataroomId },
      create: { dataroomId, ...data },
      update: { ...data },
    }),
    prisma.dataroom.update({
      where: { id: dataroomId },
      data: { brandId: null },
    }),
  ]);

  return brand;
}
