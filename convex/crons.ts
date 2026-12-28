import { cronJobs, makeFunctionReference } from "convex/server";

import { DISPATCH } from "./domain/dispatch";

/*
 * Scheduled jobs.
 *
 * The recovery sweep runs every DISPATCH.SWEEP_SECONDS (60) seconds. It calls the
 * internal function automation:sweepOutbox, which looks for due outbox work (a
 * pending row whose retry time has come, or a delivering row whose lease has
 * expired) and schedules a dispatch when there is some. It changes no row itself,
 * reads no environment and calls no service.
 *
 * The overdue reminder run (09:00 UTC) belongs to the overdue task and is not
 * scheduled here.
 */

const sweepOutboxRef = makeFunctionReference<"mutation", Record<string, never>, { scheduled: boolean }>(
  "automation:sweepOutbox",
);

const crons = cronJobs();

crons.interval("outbox delivery sweep", { seconds: DISPATCH.SWEEP_SECONDS }, sweepOutboxRef);

export default crons;
