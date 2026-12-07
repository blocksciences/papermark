// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/api/teams/[teamId]/datarooms/[id]/questions/[[...questions]].ts.
//
// This legacy pages-router endpoint predates the rebuilt rooms layer:
// live Q&A is served by app/api/rooms/[[...path]]/route.ts on top of
// lib/rooms/questions.ts. The legacy route therefore answers
// 501 Not Implemented rather than shadowing the real implementation.

import { NextApiRequest, NextApiResponse } from "next";

export async function handleRoute(
  _req: NextApiRequest,
  res: NextApiResponse,
) {
  return res.status(501).json({
    message:
      "This legacy questions endpoint is not implemented in this deployment; Q&A is served under /api/rooms.",
  });
}
