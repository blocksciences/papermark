// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from EE webhook code but does not ship it. Minimal
// original implementation derived from the observable call-site contract
// in ee/stripe/webhooks/checkout-session-completed.ts, which schedules the
// task with a long delay after a plan upgrade.
//
// Hosted lifecycle emails are not provisioned in this self-hosted
// deployment, so the task run is a deliberate no-op.

import { logger, task } from "@trigger.dev/sdk";

export type UpgradeOneMonthCheckinEmailPayload = {
  to: string;
  name: string;
  teamId: string;
};

export const sendUpgradeOneMonthCheckinEmailTask = task({
  id: "send-upgrade-one-month-checkin-email",
  run: async (payload: UpgradeOneMonthCheckinEmailPayload) => {
    logger.info("Upgrade check-in email skipped (not provisioned)", {
      teamId: payload.teamId,
    });
    return { sent: false };
  },
});
