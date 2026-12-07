// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// components/documents/document-header.tsx.
//
// Document redaction is an EE feature that has not been rebuilt for this
// deployment (and its menu entry is feature-flagged off), so the dialog
// renders nothing.

export type RedactionJobsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  documentId: string;
  documentName: string;
  onStartNew?: () => void;
};

export function RedactionJobsDialog(_props: RedactionJobsDialogProps) {
  return null;
}
