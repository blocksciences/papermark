// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Behavior-neutral implementation derived from observable call-site contracts.
export type DataroomBannerKind = "none" | "image" | "video" | "youtube";
export type ClassifiedDataroomBanner = { kind: DataroomBannerKind; src: string | null; youtubeId?: string };
export function classifyDataroomBanner(src?: string | null): ClassifiedDataroomBanner {
  if (!src) return { kind: "none", src: null };
  const yt = src.match(/(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([\w-]{6,})/);
  if (yt) return { kind: "youtube", src, youtubeId: yt[1] };
  if (/\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(src)) return { kind: "video", src };
  return { kind: "image", src };
}
