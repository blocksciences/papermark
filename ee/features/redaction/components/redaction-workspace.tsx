// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/documents/[id]/redactions/[jobId].tsx.
//
// Document redaction is an EE feature that has not been rebuilt for this
// deployment, so the workspace renders an explanatory placeholder.

export type RedactionWorkspaceProps = {
  documentId: string;
  documentName: string;
  jobId: string;
};

export function RedactionWorkspace(_props: RedactionWorkspaceProps) {
  return (
    <div className="flex h-[calc(100vh-4rem)] items-center justify-center p-6 text-center text-sm text-muted-foreground">
      Document redaction is not available in this deployment.
    </div>
  );
}
