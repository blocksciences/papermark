import { NextRequest, NextResponse } from "next/server";

import { getServerSession } from "next-auth";

import { authOptions } from "@/lib/auth/auth-options";
import prisma from "@/lib/prisma";
import { CustomUser } from "@/lib/types";

/**
 * GET /api/teams/[teamId]/billing/plan
 *
 * Clean-room implementation for the self-hosted fork. Upstream serves
 * this endpoint from its private billing tree, which the published repo
 * does not ship; without it, usePlan() gets no data and silently
 * defaults every team to "free", which paywalls multi-team creation
 * and other plan-gated UI. This deployment has no Stripe billing, so
 * the team's stored plan string is authoritative and every billing
 * lifecycle field is inert.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { teamId: string } },
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const userId = (session.user as CustomUser).id;
  const { teamId } = params;

  const userTeam = await prisma.userTeam.findUnique({
    where: {
      userId_teamId: {
        userId,
        teamId,
      },
    },
    include: {
      team: {
        select: { plan: true },
      },
    },
  });

  if (!userTeam) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return NextResponse.json({
    plan: userTeam.team.plan,
    isCustomer: false,
    subscriptionCycle: null,
    startsAt: null,
    endsAt: null,
    cancelledAt: null,
    trialEndsAt: null,
    pausedAt: null,
    isPaused: false,
    pauseStartsAt: null,
    pauseEndsAt: null,
    discount: null,
  });
}
