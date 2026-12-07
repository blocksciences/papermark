// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in
// pages/branding.tsx and pages/datarooms/[id]/branding/index.tsx.
//
// The social link-preview editor is an EE surface that has not been
// rebuilt for this deployment, so the form renders nothing; the stored
// values and the rest of the branding form are unaffected.

import type { Dispatch, SetStateAction } from "react";

export type BrandingLinkPreviewFormProps = {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  title: string;
  onTitleChange: Dispatch<SetStateAction<string>>;
  description: string;
  onDescriptionChange: Dispatch<SetStateAction<string>>;
  imageUrl: string | null;
  onImageChange: Dispatch<SetStateAction<string | null>>;
  faviconUrl: string | null;
  onFaviconChange: Dispatch<SetStateAction<string | null>>;
  inheritanceHint?: string;
};

export function BrandingLinkPreviewForm(
  _props: BrandingLinkPreviewFormProps,
) {
  return null;
}
