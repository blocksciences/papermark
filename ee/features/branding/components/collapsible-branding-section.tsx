// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in
// pages/branding.tsx and pages/datarooms/[id]/branding/index.tsx: a titled
// section that wraps arbitrary branding form content and can start
// collapsed.

import { useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export type CollapsibleBrandingSectionProps = {
  title: string;
  defaultOpen?: boolean;
  children?: ReactNode;
};

export function CollapsibleBrandingSection({
  title,
  defaultOpen = true,
  children,
}: CollapsibleBrandingSectionProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="space-y-4">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between text-left"
      >
        <span className="text-base font-semibold">{title}</span>
        <span
          aria-hidden
          className={cn(
            "text-muted-foreground transition-transform",
            open ? "rotate-180" : "",
          )}
        >
          ▾
        </span>
      </button>
      {open ? <div className="space-y-4">{children}</div> : null}
    </section>
  );
}
