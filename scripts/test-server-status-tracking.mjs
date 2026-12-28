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
const latestJobQueryStart = api.indexOf("const latestQuery=");
const latestJobQueryEnd = api.indexOf("if(result.error)throw result.error;", latestJobQueryStart);
assert.ok(latestJobQueryStart >= 0 && latestJobQueryEnd > latestJobQueryStart, "latest-job lookup query should be present");
const latestJobQuery = api.slice(latestJobQueryStart, latestJobQueryEnd);
assert.ok(latestJobQuery.indexOf('.contains("state_json",{requesterId})') < latestJobQuery.indexOf(".maybeSingle()"), "requester ID filter must run before maybeSingle");
assert.ok(latestJobQuery.indexOf('.contains("state_json",{requesterHash})') < latestJobQuery.indexOf(".maybeSingle()"), "legacy requester hash filter must run before maybeSingle");
assert.match(api, /q:"_uploader_useritem:@gd_level_archive_ AND identifier:"\+prefix\+"\*"/, "archive statistics should query the requested item prefix");
assert.match(api, /safeArchiveCount\("gd-level-archive-"\)/, "health should count archived Geometry Dash levels");
assert.match(api, /safeArchiveCount\("gd-profile-archive-"\)/, "health should count archived player profiles");
assert.match(api, /safeArchiveCount\("gd-newgrounds-song-"\)/, "health should count archived Newgrounds songs");
assert.match(api, /statistics:\s*\{\s*levels,profiles,newgroundsSongs/, "health should expose separate upload statistics for every archive type");
assert.match(api, /totals:\s*\{waiting,archived,archivedCountVerified:allArchiveCountsVerified\}/, "health should expose merged totals");
assert.match(api, /workflow:"profile-archive-uploader\.yml"/, "manual upload should dispatch the profile uploader");
assert.match(api, /workflow:"newgrounds-song-uploader\.yml"/, "manual upload should dispatch the Newgrounds uploader");
assert.match(api, /archiveCountVerified:allArchiveCountsVerified/, "health should report whether all archive totals were verified");

console.log("SELF-TEST PASSED: per-type and merged archive statistics are exposed, all uploaders can be dispatched, and server process tracking uses a stable browser ID.");
