// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Behavior-neutral implementation derived from observable call-site contracts.
"use client";
export function useViewerRequestList(_args?: Record<string, unknown>): { enabled: boolean } { return { enabled: false }; }
