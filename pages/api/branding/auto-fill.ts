import type { NextApiRequest, NextApiResponse } from "next";

import { getServerSession } from "next-auth/next";

import { authOptions } from "../auth/[...nextauth]";

// Self-hosted implementation of the branding auto-fill lookup.
// Upstream ships this endpoint in its private tree; the published
// repo's branding pages POST { url } here and read
// { logo, banner, brandColor, accentColor, accentButtonColor, name,
// domain } from the response (see ee/features/branding/lib/
// auto-fill-result.ts for the contract). This version fetches the
// target site directly: logo from the header <img> (falling back to
// the apple-touch-icon / favicon), banner from og:image, brand color
// from the theme-color meta or the logo's dominant color. Images are
// returned as data URLs so the branding form's existing save flow
// uploads them into this deployment's own storage.

const FETCH_TIMEOUT_MS = 10_000;
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const MAX_BANNER_BYTES = 5 * 1024 * 1024;

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; DataRoomBrandLookup/1.0)",
        ...(init?.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

function metaContent(html: string, key: string): string | null {
  const patterns = [
    new RegExp(
      `<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`,
      "i",
    ),
    new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`,
      "i",
    ),
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) return match[1];
  }
  return null;
}

function linkHref(html: string, rel: string): string | null {
  const match = html.match(
    new RegExp(`<link[^>]+rel=["']${rel}["'][^>]+href=["']([^"']+)["']`, "i"),
  );
  return match ? match[1] : null;
}

function findLogoSrc(html: string): string | null {
  const imgTags = html.match(/<img[^>]+>/gi) ?? [];
  for (const tag of imgTags) {
    if (!/logo/i.test(tag)) continue;
    const src = tag.match(/src=["']([^"']+)["']/i);
    if (src) return src[1];
  }
  return null;
}

async function toDataUrl(
  url: string,
  maxBytes: number,
): Promise<{ dataUrl: string; buffer: Buffer; contentType: string } | null> {
  try {
    const res = await fetchWithTimeout(url);
    if (!res.ok) return null;
    const contentType = (res.headers.get("content-type") || "").split(";")[0];
    if (!contentType.startsWith("image/")) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length === 0 || buffer.length > maxBytes) return null;
    return {
      dataUrl: `data:${contentType};base64,${buffer.toString("base64")}`,
      buffer,
      contentType,
    };
  } catch {
    return null;
  }
}

async function dominantColor(buffer: Buffer): Promise<string | null> {
  try {
    const sharpModule = (await import("sharp")) as unknown as {
      default: (input: Buffer) => {
        resize: (w: number, h: number, opts: { fit: string }) => {
          ensureAlpha: () => {
            raw: () => {
              toBuffer: (opts: {
                resolveWithObject: boolean;
              }) => Promise<{ data: Buffer; info: { channels: number } }>;
            };
          };
        };
      };
    };
    const sharp = sharpModule.default;
    const { data, info } = await sharp(buffer)
      .resize(48, 48, { fit: "inside" })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      const alpha = data[i + 3];
      if (alpha < 200) continue;
      const pr = data[i];
      const pg = data[i + 1];
      const pb = data[i + 2];
      const luminance = 0.2126 * pr + 0.7152 * pg + 0.0722 * pb;
      if (luminance > 245 || luminance < 12) continue;
      r += pr;
      g += pg;
      b += pb;
      count += 1;
    }
    if (count < 8) return null;
    const hex = (v: number) =>
      Math.round(v / count)
        .toString(16)
        .padStart(2, "0");
    return `#${hex(r)}${hex(g)}${hex(b)}`;
  } catch {
    return null;
  }
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  if (!session) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  let target: URL;
  try {
    target = new URL(rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`);
    if (!["http:", "https:"].includes(target.protocol)) throw new Error();
  } catch {
    return res.status(400).json({ error: "Invalid URL" });
  }

  let html: string;
  try {
    const page = await fetchWithTimeout(target.toString());
    if (!page.ok) {
      return res
        .status(400)
        .json({ error: `Could not load that website (${page.status})` });
    }
    html = await page.text();
  } catch {
    return res.status(400).json({ error: "Could not load that website" });
  }

  const resolve = (ref: string | null): string | null => {
    if (!ref) return null;
    try {
      return new URL(ref, target).toString();
    } catch {
      return null;
    }
  };

  const name =
    metaContent(html, "og:site_name") ??
    (html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() || null);
  const themeColor = metaContent(html, "theme-color");
  const usableThemeColor =
    themeColor && !/^#(fff|ffffff|000|000000)$/i.test(themeColor.trim())
      ? themeColor.trim()
      : null;

  const logoRef =
    findLogoSrc(html) ??
    linkHref(html, "apple-touch-icon") ??
    linkHref(html, "icon");
  const logoImage = await toDataUrl(resolve(logoRef) ?? "", MAX_LOGO_BYTES);

  const bannerRef = metaContent(html, "og:image");
  const bannerImage = bannerRef
    ? await toDataUrl(resolve(bannerRef) ?? "", MAX_BANNER_BYTES)
    : null;

  const logoColor = logoImage ? await dominantColor(logoImage.buffer) : null;
  const brandColor = usableThemeColor ?? logoColor;

  return res.status(200).json({
    name,
    domain: target.hostname.replace(/^www\./, ""),
    logo: logoImage?.dataUrl ?? null,
    banner: bannerImage?.dataUrl ?? null,
    brandColor,
    accentColor: logoColor ?? brandColor,
    accentButtonColor: logoColor ?? brandColor,
  });
}
