// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/api/jobs/send-conversation-mention-notification.ts (a
// default-exported API handler) and the shape of its sibling job routes.
//
// Mention notifications for the rebuilt rooms layer are queued through
// lib/rooms/question-notifications.ts, so this legacy job endpoint only
// enforces the internal-call contract (POST + INTERNAL_API_KEY) and then
// acknowledges without sending.

import { NextApiRequest, NextApiResponse } from "next";

export default async function handle(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  // We only allow POST requests
  if (req.method !== "POST") {
    res.status(405).json({ message: "Method Not Allowed" });
    return;
  }

  // Extract the API Key from the Authorization header
  const authHeader = req.headers.authorization;
  const token = authHeader?.split(" ")[1]; // Assuming the format is "Bearer [token]"

  // Check if the API Key matches
  if (token !== process.env.INTERNAL_API_KEY) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }

  // No-op: mention notifications are handled by the rooms notification
  // pipeline in this deployment.
  res.status(200).json({ message: "OK" });
}
