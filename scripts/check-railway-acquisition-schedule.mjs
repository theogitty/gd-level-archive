import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const acquisitionWorkflow = readFileSync(
  new URL("../.github/workflows/railway-acquisition.yml", import.meta.url),
  "utf8"
);
const manualWorkflow = readFileSync(
  new URL("../.github/workflows/railway-acquisition-trigger.yml", import.meta.url),
  "utf8"
);
const discoveryWorkflow = readFileSync(
  new URL("../.github/workflows/railway-catalogue-discovery.yml", import.meta.url),
  "utf8"
);
const discoveryRunner = readFileSync(
  new URL("./railway-catalogue-discovery.mjs", import.meta.url),
  "utf8"
);

assert.ok(
  acquisitionWorkflow.includes('    - cron: "7,22,37,52 * * * *"'),
  "The continuous playable-acquisition workflow must use the offset 15-minute schedule."
);
assert.ok(
  acquisitionWorkflow.includes("retry_ids:") &&
  acquisitionWorkflow.includes("RETRY_IDS:") &&
  acquisitionWorkflow.includes("node scripts/railway-acquisition-run.mjs"),
  "The manual acquisition workflow must expose targeted retry IDs and use the shared runner."
);
assert.ok(
  !acquisitionWorkflow.includes("actions: write") &&
  !acquisitionWorkflow.includes("disable"),
  "Continuous acquisition must not require workflow-write permission or disable itself after an import."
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
  acquisitionWorkflow.includes("group: gdla-railway-acquisition-trigger") &&
  manualWorkflow.includes("group: gdla-railway-acquisition-trigger") &&
  discoveryWorkflow.includes("group: gdla-railway-acquisition-trigger"),
  "All Railway triggers must share a concurrency group to prevent overlapping batches."
);
assert.ok(
  discoveryWorkflow.includes('    - cron: "19 */2 * * *"'),
  "The independent catalogue discovery workflow must run every two hours."
);
assert.ok(
  discoveryWorkflow.includes("vars.RAILWAY_ACQUISITION_ENABLED == 'true'"),
  "Automatic catalogue discovery must respect the existing Railway master switch."
);
assert.ok(
  discoveryWorkflow.includes("node scripts/railway-catalogue-discovery.mjs") &&
  discoveryRunner.includes("discoveryOnly: true") &&
  discoveryRunner.includes("discover: true"),
  "The separate discovery schedule must call the bounded metadata-only Railway mode."
);
assert.ok(
  acquisitionWorkflow.includes("vars.RAILWAY_ACQUISITION_ENABLED == 'true'") &&
  acquisitionWorkflow.includes("vars.RAILWAY_ACQUISITION_UNTIL_SUCCESS_ENABLED == 'true'"),
  "The continuous acquisition workflow must retain both existing explicit opt-in switches."
);

console.log("SELF-TEST PASSED: two-hour discovery schedule, continuous 15-minute playable acquisition, manual targeted retries, shared concurrency lock and opt-in gates.");
