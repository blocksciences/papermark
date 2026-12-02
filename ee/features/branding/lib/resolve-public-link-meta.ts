// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Implemented from observable call-site contracts in lib/api/links/link-data.ts.
export type ResolvedPublicLinkMeta = {
  enableCustomMetatag: boolean;
  metaTitle: string | null;
  metaDescription: string | null;
  metaImage: string | null;
  metaFavicon: string | null;
};

type BrandPreview = {
  customLinkPreviewEnabled?: boolean | null;
  linkPreviewTitle?: string | null;
  linkPreviewDescription?: string | null;
  linkPreviewImage?: string | null;
  linkPreviewFavicon?: string | null;
} | null | undefined;

export function resolvePublicLinkMeta(args: {
  link: {
    enableCustomMetatag: boolean;
    metaTitle?: string | null;
    metaDescription?: string | null;
    metaImage?: string | null;
    metaFavicon?: string | null;
  };
  teamBrand?: BrandPreview;
  dataroomBrand?: BrandPreview;
  defaultTitle: string;
}): ResolvedPublicLinkMeta {
  const brand = args.dataroomBrand ?? args.teamBrand;
  let meta: ResolvedPublicLinkMeta = {
    enableCustomMetatag: false,
    metaTitle: args.defaultTitle,
    metaDescription: null,
    metaImage: null,
    metaFavicon: null,
  };
  if (brand?.customLinkPreviewEnabled) {
    meta = {
      enableCustomMetatag: true,
      metaTitle: brand.linkPreviewTitle ?? meta.metaTitle,
      metaDescription: brand.linkPreviewDescription ?? null,
      metaImage: brand.linkPreviewImage ?? null,
      metaFavicon: brand.linkPreviewFavicon ?? null,
    };
  }
  if (args.link.enableCustomMetatag) {
    meta = {
      enableCustomMetatag: true,
      metaTitle: args.link.metaTitle ?? meta.metaTitle,
      metaDescription: args.link.metaDescription ?? meta.metaDescription,
      metaImage: args.link.metaImage ?? meta.metaImage,
      metaFavicon: args.link.metaFavicon ?? meta.metaFavicon,
    };
  }
  return meta;
}
