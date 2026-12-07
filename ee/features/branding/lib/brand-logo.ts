// Clean-room repair written by Kai for the data-room fork (2026-12-02).
// The published Papermark repo imports this module from core view components
// but does not ship it. Implemented from the observable call-site contract:
// input { logo, hideLogo } -> { kind: "custom", src } | { kind: "papermark" } | { kind: "none" }.
export type ResolvedBrandLogo =
  | { kind: "custom"; src: string }
  | { kind: "papermark" }
  | { kind: "none" };

// The brand fields the logo cache and resolver read (added 2026-12-07;
// contract observed in lib/redis/brand-logo-cache.ts).
export type BrandLogoFields = {
  logo?: string | null;
  hideLogo?: boolean | null;
};

export function resolveBrandLogo(brand?: {
  logo?: string | null;
  hideLogo?: boolean | null;
} | null): ResolvedBrandLogo {
  if (!brand || brand.hideLogo) return { kind: "none" };
  if (brand.logo) return { kind: "custom", src: brand.logo };
  return { kind: "papermark" };
}
