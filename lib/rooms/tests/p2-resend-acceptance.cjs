/* Explicit real-mail entry point: runs the full B1–B5 scenario with authorized inboxes. */
if (process.env.P2_RESEND_ACCEPTANCE !== "1") {
  throw new Error(
    "Set P2_RESEND_ACCEPTANCE=1 only for an authorized real delivery run.",
  );
}
require("./p2-smoke.cjs");
