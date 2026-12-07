// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from observable call-site contracts in
// lib/api/documents/process-document.ts and the document version routes,
// which only reference these tasks as types for `tasks.trigger(...)`.
//
// Office/Keynote -> PDF conversion is not provisioned in this deployment,
// so the task runs are deliberate no-ops that log their payload; uploads of
// already-supported formats are unaffected.

import { logger, task } from "@trigger.dev/sdk";

export type ConvertFilesPayload = {
  documentId: string;
  documentVersionId: string;
  teamId: string;
};

export const convertFilesToPdfTask = task({
  id: "convert-files-to-pdf",
  run: async (payload: ConvertFilesPayload) => {
    logger.warn(
      "convert-files-to-pdf is not provisioned in this deployment; skipping",
      payload,
    );
    return { converted: false };
  },
});

export const convertKeynoteToPdfTask = task({
  id: "convert-keynote-to-pdf",
  run: async (payload: ConvertFilesPayload) => {
    logger.warn(
      "convert-keynote-to-pdf is not provisioned in this deployment; skipping",
      payload,
    );
    return { converted: false };
  },
});
