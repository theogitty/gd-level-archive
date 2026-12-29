import assert from "node:assert/strict";
import { parseBooleanFlag, parseEnvText, selectEligiblePending } from "./gdla-home-worker.mjs";

const parsed = parseEnvText([
  "# comment",
  "SUPABASE_URL=https://example.supabase.co",
  "SUPABASE_SECRET_KEY=\"secret-value\"",
  "IA_NOTE='value with spaces'",
  "export GDLA_HOME_WORKER_UPLOAD_ENABLED=false",
  "IGNORED=value # trailing comment"
].join("\n"));

assert.equal(parsed.SUPABASE_URL, "https://example.supabase.co");
assert.equal(parsed.SUPABASE_SECRET_KEY, "secret-value");
assert.equal(parsed.IA_NOTE, "value with spaces");
assert.equal(parsed.GDLA_HOME_WORKER_UPLOAD_ENABLED, "false");
assert.equal(parsed.IGNORED, "value");

assert.equal(parseBooleanFlag("true"), true);
assert.equal(parseBooleanFlag("YES"), true);
assert.equal(parseBooleanFlag("1"), true);
assert.equal(parseBooleanFlag("false"), false);
assert.equal(parseBooleanFlag("off"), false);
assert.equal(parseBooleanFlag(undefined, true), true);
assert.throws(() => parseBooleanFlag("sometimes"), /Expected a boolean setting/);

const now = 50_000_000;
const sixHours = 6 * 60 * 60 * 1000;
const rows = [
  { level_id: "recent", last_checked_at: now - 1000, likes: 999, submitted_at: 1 },
  { level_id: "low-likes", last_checked_at: now - sixHours - 10, likes: 2, submitted_at: 9 },
  { level_id: "high-likes", last_checked_at: now - sixHours - 20, likes: 10, submitted_at: 9 },
  { level_id: "never-checked", last_checked_at: null, likes: 1, submitted_at: 10 }
];
const eligible = selectEligiblePending(rows, now);
assert.deepEqual(eligible.map((row) => row.level_id), ["never-checked", "high-likes", "low-likes"]);
assert.equal(selectEligiblePending([], now).length, 0);

console.log("PASS: home-worker env and boolean parsing");
console.log("PASS: six-hour queue cooldown and ordering");
