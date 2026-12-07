// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Behavior-neutral implementation derived from observable call-site contracts.
"use client";

// Viewer call sites pass layout hints (whether a navbar sits above the
// viewer, and the page rotation); the overlay itself renders nothing in
// this fork, so the props are accepted and unused.
export function ConfidentialViewOverlay(_props: {
  navbarAbove?: boolean;
  rotation?: number;
}) {
  return null;
}
