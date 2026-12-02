// Clean-room repair written by Kai for the data-room fork (2026-12-02).
// The published Papermark repo imports this module from core view components
// but does not ship it. Implemented from the observable call-site contract:
// input { logo, hideLogo } -> { kind: "custom", src } | { kind: "papermark" } | { kind: "none" }.
export type ResolvedBrandLogo =
  | { kind: "custom"; src: string }
  | { kind: "papermark" }
  | { kind: "none" };

export function resolveBrandLogo(brand?: {
  logo?: string | null;
  hideLogo?: boolean | null;
} | null): ResolvedBrandLogo {
  if (!brand || brand.hideLogo) return { kind: "none" };
  if (brand.logo) return { kind: "custom", src: brand.logo };
  return { kind: "papermark" };
}
