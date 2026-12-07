// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in
// pages/branding.tsx and pages/datarooms/[id]/branding/index.tsx.
//
// The rich banner editor (URL paste, media classification) is an EE
// surface that has not been rebuilt here. The pages pass their own upload
// drop zone as the `dropZone` prop, so the stub renders exactly that and
// leaves banner state management with the page.

import type { Dispatch, ReactNode, SetStateAction } from "react";

export type BannerEditorProps = {
  banner: string | null;
  setBanner: Dispatch<SetStateAction<string | null>>;
  setBannerBlobUrl: Dispatch<SetStateAction<string | null>>;
  sizeHint?: string;
  defaultBannerImage?: string;
  onUrlApplied?: () => void;
  dropZone?: ReactNode;
};

export function BannerEditor({ dropZone }: BannerEditorProps) {
  return <>{dropZone}</>;
}
