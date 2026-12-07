// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Original
// implementation derived from observable call-site contracts in
// pages/api/teams/[teamId]/branding.ts and
// pages/api/teams/[teamId]/brands/[brandId]/index.ts: delete one of the
// team's brands, keeping the team's default-brand pointer valid.
//
// Datarooms and links that referenced the brand fall back automatically:
// their brandId relations are ON DELETE SET NULL in the schema.

import type { Brand } from "@prisma/client";

import prisma from "@/lib/prisma";

export async function deleteTeamBrand(args: {
  teamId: string;
  brand: Brand;
}): Promise<void> {
  const { teamId, brand } = args;

  await prisma.$transaction(async (tx) => {
    const team = await tx.team.findUnique({
      where: { id: teamId },
      select: { defaultBrandId: true },
    });

    if (team?.defaultBrandId === brand.id) {
      // Promote the earliest remaining brand to default, or clear the
      // pointer when this was the team's only brand.
      const fallback = await tx.brand.findFirst({
        where: { teamId, id: { not: brand.id } },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      await tx.team.update({
        where: { id: teamId },
        data: { defaultBrandId: fallback?.id ?? null },
      });
    }

    await tx.brand.delete({
      where: { id: brand.id },
    });
  });
}
