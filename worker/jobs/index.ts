import type { Job } from "../types";
import { snapshotsJob } from "./snapshots";
import { alertsJob } from "./alerts";
import { automationJob } from "./automation";

// Registered in run order: snapshots first so value_drop alerts and automation
// reference a fresh baseline; automation last so it acts on the same state the
// alerts described.
export const jobs: Job[] = [snapshotsJob, alertsJob, automationJob];
