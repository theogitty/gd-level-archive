import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const api = readFileSync(new URL("../supabase/functions/archive-api/index.ts", import.meta.url), "utf8");

assert.match(index, /getServerRequesterId\(\)/, "frontend should generate a stable browser requester ID");
assert.match(index, /requesterId:serverRequesterId/, "new jobs should carry the stable requester ID");
assert.match(index, /jobs\/latest.*requesterId=/, "latest-job lookup should include the requester ID");
assert.match(index, /d\.archived/, "archive status should use the lifetime Archive.org count");
assert.match(index, /scheduled workers still check the queues every five minutes/i, "manual dispatch failures should explain the scheduled fallback");

assert.match(api, /normalizeRequesterId\(value:unknown\)/, "API should validate requester IDs");
assert.match(api, /contains\("state_json",\{requesterId\}\)/, "latest-job lookup should prefer stable requester ID");
assert.match(api, /contains\("state_json",\{requesterHash\}\)/, "API should retain legacy IP-hash lookup");
assert.match(api, /_uploader_useritem:@gd_level_archive_ AND identifier:gd-level-archive-\*/, "archive total should query only this uploader's GDLA level items");
assert.match(api, /archiveCountVerified:archived!==null/, "health should report whether the archive total was verified");

console.log("SELF-TEST PASSED: archived total uses Internet Archive items and server process tracking uses a stable browser ID.");
