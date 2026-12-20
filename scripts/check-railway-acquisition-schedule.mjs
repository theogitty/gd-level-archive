import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const retryWorkflow = readFileSync(
  new URL("../.github/workflows/railway-acquisition-until-success.yml", import.meta.url),
  "utf8"
);
const manualWorkflow = readFileSync(
  new URL("../.github/workflows/railway-acquisition-trigger.yml", import.meta.url),
  "utf8"
);

assert.ok(
  retryWorkflow.includes('    - cron: "7,22,37,52 * * * *"'),
  "The self-stopping retry workflow must use the offset 15-minute schedule."
);
assert.ok(
  !manualWorkflow.includes("schedule:"),
  "The legacy trigger must remain manual-only to avoid a second cron workflow."
);
assert.ok(
  manualWorkflow.includes("workflow_dispatch:"),
  "The legacy manual trigger must remain available."
);
assert.ok(
  retryWorkflow.includes("group: gdla-railway-acquisition-trigger") &&
  manualWorkflow.includes("group: gdla-railway-acquisition-trigger"),
  "Both workflows must share a concurrency group to prevent overlapping Railway batches."
);
assert.ok(
  retryWorkflow.includes("vars.RAILWAY_ACQUISITION_ENABLED == 'true'") &&
  retryWorkflow.includes("vars.RAILWAY_ACQUISITION_UNTIL_SUCCESS_ENABLED == 'true'"),
  "The retry workflow must retain both explicit opt-in switches."
);

console.log("SELF-TEST PASSED: offset retry schedule, manual-only legacy trigger, shared concurrency lock and opt-in gates.");
