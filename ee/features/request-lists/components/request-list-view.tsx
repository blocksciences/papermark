// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/datarooms/[id]/tasks/index.tsx.
//
// The request-list UI is an EE feature that has not been rebuilt for this
// deployment, so the view renders an explanatory placeholder instead of
// the checklist.

export type RequestListViewProps = {
  dataroomId: string;
};

export function RequestListView(_props: RequestListViewProps) {
  return (
    <div className="rounded-md border border-dashed p-6 text-sm text-muted-foreground">
      Request lists are not available in this deployment.
    </div>
  );
}
