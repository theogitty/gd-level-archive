import assert from "node:assert/strict";
import {
  fetchBoomlingsLevelById, fetchBoomlingsLevelPage, fetchBoomlingsUser
} from "./boomlings-api.mjs";

// Manual/scheduled live check for the unauthenticated public Geometry Dash API.
// This deliberately does not call GDBrowser: a Cloudflare challenge there must
// not be able to break GDLA's primary metadata path.
const user = await fetchBoomlingsUser("RobTop");
assert.ok(user?.playerID, "getGJUsers20/getGJUserInfo20 did not resolve RobTop.");
assert.ok(user?.accountID, "The public user response did not include RobTop's account ID.");

const page = await fetchBoomlingsLevelPage(user.playerID, 0);
assert.ok(Array.isArray(page.rows), "getGJLevels21 did not return a level array.");
assert.ok(page.rows.length > 0, "RobTop's public user-level search returned no levels.");

const first = page.rows[0];
assert.ok(/^\d{1,12}$/.test(first.id), "The returned level has no valid numeric ID.");
assert.ok(first.name, "The returned level has no name.");

const byId = await fetchBoomlingsLevelById(first.id);
assert.equal(byId?.id, first.id, "The type=10 level lookup did not return the same level.");

console.log("BOOMLINGS_SMOKE_TEST_PASSED " + JSON.stringify({
  playerID: user.playerID,
  accountID: user.accountID,
  username: user.username,
  levelsOnFirstPage: page.rows.length,
  firstLevelID: first.id,
  firstLevelName: first.name,
  morePages: page.hasMore,
}));
