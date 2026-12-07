// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/datarooms/[id]/branding/index.tsx: a read-only social-card preview
// of the link-preview title, description, image and favicon.

export type BrandingSocialPreviewReadonlyProps = {
  title: string;
  description: string;
  image: string | null;
  favicon: string | null;
};

export function BrandingSocialPreviewReadonly({
  title,
  description,
  image,
  favicon,
}: BrandingSocialPreviewReadonlyProps) {
  return (
    <div className="overflow-hidden rounded-md border">
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt="" className="h-32 w-full object-cover" />
      ) : (
        <div className="h-32 w-full bg-muted" />
      )}
      <div className="space-y-1 p-3">
        <div className="flex items-center gap-2">
          {favicon ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={favicon} alt="" className="h-4 w-4" />
          ) : null}
          <p className="truncate text-sm font-medium">
            {title || "Page title"}
          </p>
        </div>
        <p className="line-clamp-2 text-xs text-muted-foreground">
          {description || "Page description"}
        </p>
      </div>
    </div>
  );
}
