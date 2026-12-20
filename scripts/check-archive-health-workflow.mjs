import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const workflow = readFileSync(
  new URL("../.github/workflows/archive-health.yml", import.meta.url),
  "utf8"
);
const blocks = [...workflow.matchAll(/^ {10}node --input-type=module <<'NODE'\\r?\\n([\\s\\S]*?)^ {10}NODE$/gm)];
assert.ok(blocks.length >= 2, "Expected to find embedded Node.js heredoc checks in archive-health.yml.");

for (let index = 0; index < blocks.length; index++) {
  const code = blocks[index][1]
    .split(/\\r?\\n/)
    .map((line) => line.startsWith("          ") ? line.slice(10) : line)
    .join("\\n");
  const checked = spawnSync(process.execPath, ["--check", "--input-type=module", "-"], {
    input: code,
    encoding: "utf8",
  });
  assert.equal(
    checked.status,
    0,
    "archive-health.yml embedded Node block " + (index + 1) + " has a syntax error:\\n" +
      String(checked.stderr || checked.stdout || "No diagnostic returned.")
  );
}

console.log("SELF-TEST PASSED: " + blocks.length + " embedded Node.js blocks in archive-health.yml parse successfully.");
