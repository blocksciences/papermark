import { NextRequest } from "next/server";

import { handleRoomRequest } from "@/lib/rooms/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: { path?: string[] } };
const handle = (request: NextRequest, { params }: Context) =>
  handleRoomRequest(request, params.path ?? []);
export {
  handle as GET,
  handle as POST,
  handle as PATCH,
  handle as PUT,
  handle as DELETE,
};
