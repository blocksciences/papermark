// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/api/teams/[teamId]/datarooms/trial.ts, which schedules the three
// tasks with delays and reads back the run ids.
//
// The hosted trial-email sequence is not part of this self-hosted
// deployment, so the task runs are deliberate no-ops; scheduling still
// returns run handles exactly as the caller expects.

import { logger, task } from "@trigger.dev/sdk";

export type DataroomTrialInfoEmailPayload = {
  to: string;
  useCase: string;
  name: string;
};

export type DataroomTrialScheduledEmailPayload = {
  to: string;
  name: string;
  teamId: string;
};

export const sendDataroomTrialInfoEmailTask = task({
  id: "send-dataroom-trial-info-email",
  run: async (payload: DataroomTrialInfoEmailPayload) => {
    logger.info("Trial info email skipped (not provisioned)", {
      teamId: undefined,
      to: payload.to,
    });
    return { sent: false };
  },
});

export const sendDataroomTrial24hReminderEmailTask = task({
  id: "send-dataroom-trial-24h-reminder-email",
  run: async (payload: DataroomTrialScheduledEmailPayload) => {
    logger.info("Trial reminder email skipped (not provisioned)", {
      teamId: payload.teamId,
    });
    return { sent: false };
  },
});

export const sendDataroomTrialExpiredEmailTask = task({
  id: "send-dataroom-trial-expired-email",
  run: async (payload: DataroomTrialScheduledEmailPayload) => {
    logger.info("Trial expired email skipped (not provisioned)", {
      teamId: payload.teamId,
    });
    return { sent: false };
  },
});
