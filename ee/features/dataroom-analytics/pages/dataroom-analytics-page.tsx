// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/datarooms/[id]/analytics/index.tsx (a default-exported page
// component).
//
// This legacy per-dataroom analytics page is an EE surface that has not
// been rebuilt here; the rebuilt rooms layer serves its own analytics
// through /api/rooms. The page renders an explanatory placeholder inside
// the standard app layout.

import AppLayout from "@/components/layouts/app";

export default function DataroomAnalyticsPage() {
  return (
    <AppLayout>
      <div className="relative mx-2 mb-10 mt-4 px-1 sm:mx-3 md:mx-5 md:mt-5 lg:mx-7 lg:mt-8 xl:mx-10">
        <h3 className="text-2xl font-semibold tracking-tight text-foreground">
          Analytics
        </h3>
        <p className="mt-4 text-sm text-muted-foreground">
          This analytics view is not available in this deployment.
        </p>
      </div>
    </AppLayout>
  );
}
