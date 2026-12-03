-- Room archival is independent of link archival and freeze state.
ALTER TABLE "Dataroom" ADD COLUMN "archivedAt" TIMESTAMP(3);
