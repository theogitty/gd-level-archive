import {
  fetchBoomlingsLevelById, fetchBoomlingsLevelPage, fetchBoomlingsUser
} from "./boomlings-api.mjs";

function asArray(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.levels)) return data.levels;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data?.results)) return data.results;
  return [];
}

async function gdbJson(path) {
  const response = await fetch("https://gdbrowser.com/api" + path, {
    headers: { accept: "application/json", "user-agent": "GDLevelArchive-local-metadata-smoke-test/1.0" },
    signal: AbortSignal.timeout(20000)
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error("GDBrowser returned HTTP " + response.status +
      (body.trim() ? ": " + body.replace(/\\s+/g, " ").trim().slice(0, 160) : "."));
  }
  let data;
  try { data = JSON.parse(body); }
  catch { throw new Error("GDBrowser returned invalid JSON."); }
  if (!data || data.error || data === -1 || data === "-1") {
    throw new Error("GDBrowser returned no public profile or level data.");
  }
  return data;
}

async function checkBoomlings() {
  const user = await fetchBoomlingsUser("RobTop");
  if (!user?.playerID || !user?.accountID) throw new Error("Official user lookup did not return valid public identity.");
  const page = await fetchBoomlingsLevelPage(user.playerID, 0);
  if (!Array.isArray(page.rows) || !page.rows.length) throw new Error("Official user-level search returned no levels.");
  const first = page.rows[0];
  const byId = await fetchBoomlingsLevelById(first.id);
  if (byId?.id !== first.id) throw new Error("Official direct level lookup did not return the same level.");
  return {
    username: user.username, playerID: user.playerID, accountID: user.accountID,
    levelsOnFirstPage: page.rows.length, firstLevelID: first.id, firstLevelName: first.name
  };
}

async function checkGDBrowser() {
  const profile = await gdbJson("/profile/RobTop");
  const playerID = String(profile.playerID || profile.playerId || profile.id || "");
  if (!/^\d{1,12}$/.test(playerID)) throw new Error("GDBrowser profile lookup returned no numeric player ID.");
  const levels = asArray(await gdbJson("/search/" + encodeURIComponent(playerID) +
    "?user=1&count=500&page=0"));
  if (!levels.length) throw new Error("GDBrowser creator-level search returned no levels.");
  const firstID = String(levels[0].id || levels[0].levelID || "");
  if (!/^\d{1,12}$/.test(firstID)) throw new Error("GDBrowser creator search returned no numeric level ID.");
  const level = await gdbJson("/level/" + encodeURIComponent(firstID));
  if (String(level.id || "") !== firstID) throw new Error("GDBrowser direct level lookup did not return the same level.");
  return {
    username: String(profile.username || profile.name || "RobTop"),
    playerID, levelsOnFirstPage: levels.length, firstLevelID: firstID,
    firstLevelName: String(level.name || level.title || "")
  };
}

async function attempt(label, operation) {
  try {
    const details = await operation();
    console.log(label + "_SMOKE_TEST_PASSED " + JSON.stringify(details));
    return { available: true, details };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 350);
    console.warn(label + "_SMOKE_TEST_FAILED " + message);
    return { available: false, error: message };
  }
}

// Test both real metadata sources in sequence. The submission workers use the
// official API first and GDBrowser only as a fallback; either source being
// reachable is enough for local metadata discovery to make progress.
const boomlings = await attempt("BOOMLINGS", checkBoomlings);
const gdbrowser = await attempt("GDBROWSER", checkGDBrowser);
console.log("GDLA_METADATA_SOURCE_SMOKE_RESULT " + JSON.stringify({
  boomlings: boomlings.available,
  gdbrowser: gdbrowser.available
}));
if (!boomlings.available && !gdbrowser.available) {
  throw new Error("Neither public metadata source is reachable from this network. The local worker will not be able to resolve creator profiles yet.");
}
console.log("GDLA_METADATA_SOURCE_SMOKE_PASSED");
