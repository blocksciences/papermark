// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in the
// *_ppreview_demo pages: the hook seeds branding params from the page URL
// on first paint and then live-updates them from postMessage payloads sent
// by the branding editor's preview chrome, so the preview never reloads.

import { useEffect, useState } from "react";

export type BrandingPreviewParams = {
  brandLogo: string;
  hideLogo: string;
  brandColor: string;
  brandBanner: string;
  accentColor: string;
  applyAccentColorToDataroomView: string;
  cardLayout: string;
  showFolderTree: string;
  ctaLabel: string;
  ctaUrl: string;
  accentButtonColor: string;
  viewerHeaderStyle: string;
  hideFolderIconsInMain: string;
  welcomeMessage: string;
};

const PARAM_KEYS: (keyof BrandingPreviewParams)[] = [
  "brandLogo",
  "hideLogo",
  "brandColor",
  "brandBanner",
  "accentColor",
  "applyAccentColorToDataroomView",
  "cardLayout",
  "showFolderTree",
  "ctaLabel",
  "ctaUrl",
  "accentButtonColor",
  "viewerHeaderStyle",
  "hideFolderIconsInMain",
  "welcomeMessage",
];

const EMPTY_PARAMS: BrandingPreviewParams = {
  brandLogo: "",
  hideLogo: "",
  brandColor: "",
  brandBanner: "",
  accentColor: "",
  applyAccentColorToDataroomView: "",
  cardLayout: "",
  showFolderTree: "",
  ctaLabel: "",
  ctaUrl: "",
  accentButtonColor: "",
  viewerHeaderStyle: "",
  hideFolderIconsInMain: "",
  welcomeMessage: "",
};

function pickParams(source: {
  get: (key: string) => string | null | undefined;
}): Partial<BrandingPreviewParams> {
  const picked: Partial<BrandingPreviewParams> = {};
  for (const key of PARAM_KEYS) {
    const value = source.get(key);
    if (typeof value === "string") {
      picked[key] = value;
    }
  }
  return picked;
}

export function useBrandingPreviewParams(): BrandingPreviewParams {
  const [params, setParams] = useState<BrandingPreviewParams>(() => {
    if (typeof window === "undefined") return EMPTY_PARAMS;
    const query = new URLSearchParams(window.location.search);
    return { ...EMPTY_PARAMS, ...pickParams(query) };
  });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as
        | { type?: string; params?: Record<string, unknown> }
        | null
        | undefined;
      if (!data || data.type !== "branding-preview-params" || !data.params) {
        return;
      }
      const incoming = data.params;
      setParams((previous) => ({
        ...previous,
        ...pickParams({
          get: (key) =>
            typeof incoming[key] === "string"
              ? (incoming[key] as string)
              : undefined,
        }),
      }));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return params;
}
