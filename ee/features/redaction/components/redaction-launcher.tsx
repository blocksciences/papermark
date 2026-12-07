// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/documents/[id]/index.tsx.
//
// Document redaction is an EE feature that has not been rebuilt for this
// deployment, so the launcher renders nothing.

export type RedactionLauncherProps = {
  documentId: string;
  documentName: string;
  documentType?: string | null;
};

export function RedactionLauncher(_props: RedactionLauncherProps) {
  return null;
}
