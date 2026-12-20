import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const gatedWorkflows = [
  [".github/workflows/import-hf-mapped-shards.yml", "import"],
  [".github/workflows/import-kuzheren-small-dataset.yml", "import"],
  [".github/workflows/import-retro-dataset.yml", "import"],
  [".github/workflows/import-hf-pending-dynamic.yml", "recover"],
  [".github/workflows/import-hf-row-slice-levels.yml", "import"],
];

for (const [path, jobName] of gatedWorkflows) {
  const workflow = readFileSync(new URL("../" + path, import.meta.url), "utf8");
  assert.match(workflow, /^on:\n  workflow_dispatch:/m, path + " must remain manually dispatchable.");
  assert.doesNotMatch(workflow, /^  schedule:/m, path + " must not have a scheduled import trigger.");
  assert.doesNotMatch(workflow, /^  push:/m, path + " must not import automatically after a code push.");
  assert.match(
    workflow,
    /confirm_source_license:\n[\s\S]*?default: false\n[\s\S]*?type: boolean/,
    path + " must default the source-license confirmation to false."
  );
  assert.match(
    workflow,
    new RegExp("^  " + jobName + ":\\n    if: inputs\\.confirm_source_license == true", "m"),
    path + " must skip the import job unless the user confirms source rights."
  );
}

const probe = readFileSync(
  new URL("../.github/workflows/probe-main-dataset-row-mapping.yml", import.meta.url),
  "utf8"
);
assert.match(probe, /^on:\n  workflow_dispatch:/m, "The raw full-data mapping probe must remain manually dispatchable.");
assert.doesNotMatch(probe, /^  schedule:/m, "The raw full-data mapping probe must not run on a schedule.");
assert.doesNotMatch(probe, /^  push:/m, "The raw full-data mapping probe must not run automatically after code pushes.");

console.log("SELF-TEST PASSED: full-data dataset imports and raw-data probes remain manual-only; imports require explicit source-license confirmation.");
