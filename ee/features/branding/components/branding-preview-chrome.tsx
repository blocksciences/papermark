// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in
// pages/branding.tsx and pages/datarooms/[id]/branding/index.tsx.
//
// Renders a browser-chrome frame around one of the / *_ppreview_demo
// preview pages: the iframe is seeded with the branding params in the
// query string and kept in sync by posting the params to the frame
// whenever they change (the demo pages listen for those messages via
// useBrandingPreviewParams).

import { useEffect, useMemo, useRef } from "react";

export type BrandingPreviewChromeProps = {
  name: string;
  basePath: string;
  urlLabel: string;
  params: Record<string, string | undefined>;
};

export function BrandingPreviewChrome({
  name,
  basePath,
  urlLabel,
  params,
}: BrandingPreviewChromeProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const src = useMemo(() => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        query.set(key, value);
      }
    }
    const serialized = query.toString();
    return serialized ? `${basePath}?${serialized}` : basePath;
  }, [basePath, params]);

  // Push live updates to the already-loaded frame instead of reloading it.
  useEffect(() => {
    const frame = iframeRef.current;
    if (!frame?.contentWindow) return;
    frame.contentWindow.postMessage({ type: "branding-preview-params", params }, "*");
  }, [params]);

  return (
    <div className="overflow-hidden rounded-lg border bg-background">
      <div className="flex items-center gap-2 border-b bg-muted/50 px-3 py-2">
        <span className="flex gap-1.5" aria-hidden>
          <span className="h-2.5 w-2.5 rounded-full bg-gray-300" />
          <span className="h-2.5 w-2.5 rounded-full bg-gray-300" />
          <span className="h-2.5 w-2.5 rounded-full bg-gray-300" />
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {urlLabel}
        </span>
      </div>
      <iframe
        ref={iframeRef}
        title={name}
        src={src}
        className="h-[560px] w-full border-0"
      />
    </div>
  );
}
