// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Behavior-neutral implementation derived from observable call-site contracts.
export function useLogoTone(_src?: string | null): { tone: "light" | "dark"; imgProps: Record<string, unknown> } {
  return { tone: "dark", imgProps: {} };
}
