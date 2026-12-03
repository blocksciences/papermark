import { NextRequest, NextResponse } from "next/server";

// Edge-compatible: consult the Node route so cached legacy room pages cannot disclose an unfiltered tree.
export async function roomAccessRedirect(
  request: NextRequest,
  custom?: { domain: string; slug: string },
) {
  const match = request.nextUrl.pathname.match(/^\/view\/([^/]+)(?:\/.*)?$/);
  const legacyDomain = request.nextUrl.pathname.match(
    /^\/view\/domains\/([^/]+)\/([^/]+)/,
  );
  const domain =
    custom ??
    (legacyDomain ? { domain: legacyDomain[1], slug: legacyDomain[2] } : null);
  if (!domain && (!match || match[1] === "rooms")) return null;
  try {
    const origin = process.env.NEXT_PUBLIC_BASE_URL ?? request.nextUrl.origin;
    const response = await fetch(
      new URL(
        domain
          ? "/api/rooms/entry/domain?" + new URLSearchParams(domain)
          : "/api/rooms/entry/" + encodeURIComponent(match![1]),
        origin,
      ),
      { cache: "no-store", signal: AbortSignal.timeout(10000) },
    );
    if (!response.ok) throw new Error("Entry lookup failed");
    const value = await response.json();
    if (value.controlled)
      return NextResponse.redirect(
        new URL(
          "/view/rooms/" +
            encodeURIComponent(domain ? value.linkId : match![1]),
          domain ? origin : request.url,
        ),
      );
    return null;
  } catch {
    return new NextResponse("Unable to load shared link. Try again.", {
      status: 503,
    });
  }
}
