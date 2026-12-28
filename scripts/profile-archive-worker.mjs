// Monotonic, durable public-profile crawler. A numeric player-ID cursor guarantees
// that repeated scheduled runs keep advancing through the Geometry Dash player-ID
// space instead of depending on popularity, discovery links, or a random sample.
import { createHash } from "node:crypto";
import {
  extractCommentRows, normalizeCommentRecord, validatePublicProfileIdentity
} from "./profile-archive-utils.mjs";
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_KEY) throw new Error("Missing Supabase profile-crawler configuration.");
const BASE = SUPABASE_URL.replace(/\/+$/, "") + "/rest/v1/";
const HEADERS = {
  apikey: SUPABASE_KEY,
  ...(SUPABASE_KEY.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + SUPABASE_KEY }),
  accept: "application/json"
};
const VALID_PROFILES_PER_RUN = 3;
const MAX_IDS_PER_RUN = 150;
const REQUEST_DELAY_MS = 180;
const MAX_COMMENT_PAGES = 1000;
const MAX_ICON_BYTES = 5 * 1024 * 1024;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ICON_FORMS = [
  ["cube", "icon"], ["ship", "ship"], ["ball", "ball"], ["ufo", "ufo"],
  ["wave", "wave"], ["robot", "robot"], ["spider", "spider"],
  ["swing", "swing"], ["jetpack", "jetpack"], ["cursed", "deathEffect"]
];
function query(values) { return new URLSearchParams(values).toString(); }
function sha256(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
async function rest(path, options = {}) {
  const response = await fetch(BASE + path, {
    ...options, headers: { ...HEADERS, ...(options.headers || {}) },
    signal: options.signal || AbortSignal.timeout(30000)
  });
  const body = await response.text();
  if (!response.ok) throw new Error("Supabase REST HTTP " + response.status + ": " + body.slice(0, 300));
  if (!body) return [];
  try { return JSON.parse(body); } catch { throw new Error("Supabase returned invalid JSON."); }
}
async function publicJson(path) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch("https://gdbrowser.com/api" + path, {
        headers: { accept: "application/json", "user-agent": "GD-Level-Archive/1.0" },
        signal: AbortSignal.timeout(25000)
      });
      const body = await response.text();
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("GDBrowser HTTP " + response.status + ": " + body.slice(0, 180));
      if (!body.trim() || body.trim() === "-1") return null;
      let data;
      try { data = JSON.parse(body); } catch { throw new Error("GDBrowser returned invalid JSON for " + path + "."); }
      if (data === -1 || data === "-1" || data?.error) return null;
      return data;
    } catch (error) {
      lastError = error;
      if (attempt < 2) await pause(500 * (attempt + 1));
    }
  }
  throw lastError || new Error("GDBrowser public API request failed.");
}
function pageDetails(payload) {
  const rows = extractCommentRows(payload);
  const first = rows[0] || {};
  const pageCount = Number(payload?.pages ?? payload?.totalPages ?? payload?.pageCount ??
    payload?.pagination?.pages ?? first.pages ?? first.totalPages ?? 0);
  const total = Number(payload?.total ?? payload?.totalCount ?? payload?.pagination?.total ?? first.total ?? 0);
  return { rows, pageCount, total };
}
async function fetchPublicCommentCollection(identifier, type) {
  const comments = [];
  const seenPages = new Set();
  for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
    const path = "/comments/" + encodeURIComponent(identifier) + "?type=" +
      encodeURIComponent(type) + "&count=1000&page=" + page;
    const payload = await publicJson(path);
    if (payload === null) {
      return { comments, status: page === 0 ? "not-public-or-endpoint-unavailable" :
        "partial-endpoint-unavailable", pagesRead: page };
    }
    const detail = pageDetails(payload);
    const signature = sha256(Buffer.from(JSON.stringify(detail.rows), "utf8"));
    if (seenPages.has(signature)) return { comments, status: "stopped-repeated-page", pagesRead: page };
    seenPages.add(signature);
    for (const item of detail.rows) comments.push(normalizeCommentRecord(item));
    await pause(REQUEST_DELAY_MS);
    if (detail.pageCount > 0 && page + 1 >= detail.pageCount) {
      return { comments, status: "complete", pagesRead: page + 1, total: detail.total || comments.length };
    }
    if (detail.rows.length < 1000) {
      return { comments, status: "complete", pagesRead: page + 1, total: detail.total || comments.length };
    }
  }
  throw new Error("Public " + type + " history exceeded the " + MAX_COMMENT_PAGES + "-page safety bound.");
}
function normalizeMimeType(value) {
  const mime = String(value || "").split(";")[0].trim().toLowerCase();
  return ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" })[mime] || "";
}
async function fetchProfileIcons(playerID, profile) {
  const icons = [], errors = [];
  for (const [form, field] of ICON_FORMS) {
    const raw = profile[field];
    if (raw === undefined || raw === null || !/^[0-9]{1,6}$/.test(String(raw))) continue;
    const url = "https://gdbrowser.com/icon/" + encodeURIComponent(playerID) +
      "?form=" + encodeURIComponent(form) + "&player=1&size=512";
    const response = await fetch(url, {
      headers: { accept: "image/png,image/jpeg,image/webp", "user-agent": "GD-Level-Archive/1.0" },
      signal: AbortSignal.timeout(25000)
    });
    if (response.status === 404) { errors.push({ form, reason: "icon-endpoint-returned-404" }); continue; }
    if (!response.ok) throw new Error("GDBrowser " + form + " icon returned HTTP " + response.status + ".");
    const mimeType = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const extension = normalizeMimeType(mimeType);
    if (!extension) { errors.push({ form, reason: "unsupported-content-type:" + mimeType }); continue; }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_ICON_BYTES) { errors.push({ form, reason: "empty-or-oversized-image" }); continue; }
    icons.push({
      form, fileName: "icon-" + form + "." + extension, mimeType, extension,
      size: bytes.length, sha256: sha256(bytes), contentBase64: bytes.toString("base64")
    });
    await pause(REQUEST_DELAY_MS);
  }
  return { icons, errors };
}
async function getCrawlState() {
  const rows = await rest("profile_crawl_state?select=*&id=eq.true&limit=1");
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw new Error("The profile_crawl_state singleton is missing. Apply the profile archive migration first.");
  }
  return rows[0];
}
async function saveCursor(currentID, nextID, outcome) {
  const values = {
    next_player_id: String(nextID),
    checked_ids: Number(outcome.checked_ids || 0),
    profiles_found: Number(outcome.profiles_found || 0),
    profiles_missing: Number(outcome.profiles_missing || 0),
    profiles_queued: Number(outcome.profiles_queued || 0),
    profiles_archived: Number(outcome.profiles_archived || 0),
    profiles_duplicate: Number(outcome.profiles_duplicate || 0),
    profiles_invalid: Number(outcome.profiles_invalid || 0),
    profiles_restricted: Number(outcome.profiles_restricted || 0),
    last_player_id: String(currentID), last_outcome: String(outcome.last_outcome || "checked"),
    updated_at: Date.now()
  };
  const rows = await rest("profile_crawl_state?id=eq.true&next_player_id=eq." + encodeURIComponent(String(currentID)), {
    method: "PATCH", headers: { "content-type": "application/json", prefer: "return=representation" },
    body: JSON.stringify(values)
  });
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error("Profile crawl cursor changed unexpectedly; no progress was committed.");
  return rows[0];
}
async function priorProfile(playerID) {
  return await rest("profiles?select=player_id,status,archive_identifier&player_id=eq." +
    encodeURIComponent(playerID) + "&limit=1");
}
async function checkArchiveProfile(playerID) {
  const identifier = "gd-profile-archive-" + playerID;
  const response = await fetch("https://archive.org/metadata/" + encodeURIComponent(identifier), {
    headers: { accept: "application/json" }, signal: AbortSignal.timeout(20000)
  });
  if (response.status === 404) return { verified: true, archived: false, identifier };
  if (!response.ok) throw new Error("Internet Archive profile duplicate check returned HTTP " + response.status + ".");
  const data = await response.json();
  if (data?.is_dark === true || Number(data?.is_dark) === 1) {
    return { verified: false, restricted: true, identifier, error: "Internet Archive profile item is dark/restricted." };
  }
  if ((Array.isArray(data) && data.length === 0) ||
      (data && typeof data === "object" && !Array.isArray(data) && Object.keys(data).length === 0)) {
    return { verified: true, archived: false, identifier };
  }
  if (!Array.isArray(data?.files)) throw new Error("Internet Archive profile metadata was not a verifiable file listing.");
  const pattern = new RegExp("^profile-" + playerID + "-v[1-9][0-9]*\\.json$", "i");
  const archived = data.files.some((file) => typeof file?.name === "string" &&
    (pattern.test(file.name) || file.name === "profile-" + playerID + ".json" || file.name === "profile.json"));
  return { verified: true, archived, identifier };
}
async function insertProfile(row) {
  const inserted = await rest("profiles?on_conflict=player_id", {
    method: "POST",
    headers: { "content-type": "application/json", prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify(row)
  });
  return Array.isArray(inserted) && inserted.length === 1;
}
async function processPlayerID(playerID, counters) {
  const prior = await priorProfile(playerID);
  if (Array.isArray(prior) && prior.length) {
    counters.profiles_duplicate += 1;
    return "database-duplicate";
  }

  const profile = await publicJson("/profile/" + encodeURIComponent(playerID) + "?player=1");
  if (!profile || typeof profile !== "object") {
    counters.profiles_missing += 1;
    return "no-public-profile";
  }
  const identity = validatePublicProfileIdentity(playerID, profile);
  if (!identity.valid) {
    counters.profiles_invalid += 1;
    return "invalid-public-profile:" + identity.reason;
  }

  const accountID = String(profile.accountID ?? profile.accountId ?? "");
  const username = identity.username;
  counters.profiles_found += 1;
  const archive = await checkArchiveProfile(playerID);
  if (!archive.verified && !archive.restricted) {
    throw new Error(archive.error || "Could not verify the existing Internet Archive profile item.");
  }

  if (archive.restricted) {
    const now = Date.now();
    const inserted = await insertProfile({
      player_id: playerID,
      account_id: accountID || null,
      username,
      status: "restricted",
      source_url: "https://gdbrowser.com/u/" + encodeURIComponent(username),
      profile_json: {
        schema: "gdla-public-profile-v1",
        playerID, accountID, username, profile,
        archiveRestricted: true
      },
      icons_json: [],
      submitted_at: now,
      last_checked_at: now,
      archive_identifier: archive.identifier,
      archive_url: "https://archive.org/details/" + archive.identifier,
      archived_at: null,
      last_error: archive.error || "The existing Internet Archive item is restricted; it was not modified.",
      updated_at: now
    });
    if (!inserted) counters.profiles_duplicate += 1;
    else counters.profiles_restricted += 1;
    return "archive-restricted";
  }

  if (archive.archived) {
    const now = Date.now();
    const inserted = await insertProfile({
      player_id: playerID,
      account_id: accountID || null,
      username,
      status: "uploaded",
      source_url: "https://gdbrowser.com/u/" + encodeURIComponent(username),
      profile_json: {
        schema: "gdla-public-profile-v1",
        playerID, accountID, username, profile,
        archiveDuplicate: true
      },
      icons_json: [],
      submitted_at: now,
      last_checked_at: now,
      archive_identifier: archive.identifier,
      archive_url: "https://archive.org/details/" + archive.identifier,
      archived_at: now,
      last_error: null,
      updated_at: now
    });
    if (!inserted) counters.profiles_duplicate += 1;
    else counters.profiles_archived += 1;
    return "already-in-archive";
  }

  const visibility = String(profile.commentHistory ?? profile.commentHistoryVisibility ?? "unknown").toLowerCase();
  let history = { comments: [], status: "not-public", pagesRead: 0 };
  if (visibility === "all") history = await fetchPublicCommentCollection(playerID, "commentHistory");
  let profilePosts = { comments: [], status: "not-requested", pagesRead: 0 };
  if (/^[1-9][0-9]{0,11}$/.test(accountID)) {
    profilePosts = await fetchPublicCommentCollection(accountID, "profile");
  }
  const icons = await fetchProfileIcons(playerID, profile);
  const iconManifest = icons.icons.map((icon) => ({
    form: icon.form, filename: icon.fileName, mimeType: icon.mimeType,
    size: icon.size, sha256: icon.sha256
  }));
  const snapshot = {
    schema: "gdla-public-profile-v1", playerID, accountID, username,
    profileSource: "https://gdbrowser.com/api/profile/" + playerID + "?player=1",
    profile, commentHistoryVisibility: visibility, commentHistoryStatus: history.status,
    commentHistoryPagesRead: history.pagesRead, commentHistory: history.comments,
    profilePostsStatus: profilePosts.status, profilePostsPagesRead: profilePosts.pagesRead,
    profilePosts: profilePosts.comments, iconManifest, iconFetchErrors: icons.errors
  };
  const now = Date.now();
  const inserted = await insertProfile({
    player_id: playerID, account_id: accountID || null, username, status: "pending",
    source_url: "https://gdbrowser.com/u/" + encodeURIComponent(username),
    profile_json: snapshot, icons_json: icons.icons, submitted_at: now,
    last_checked_at: null, archive_identifier: null, archive_url: null, archived_at: null,
    last_error: icons.errors.length ? "One or more icon forms were not returned by the public icon endpoint." : null,
    updated_at: now
  });
  if (!inserted) { counters.profiles_duplicate += 1; return "database-duplicate-after-scan"; }
  counters.profiles_queued += 1;
  return "queued-for-archive";
}
async function main() {
  const state = await getCrawlState();
  let playerID = Number(state.next_player_id || 1);
  if (!Number.isSafeInteger(playerID) || playerID < 1 || playerID > 999999999999) {
    throw new Error("Stored profile player-ID cursor is outside the supported numeric range.");
  }
  const counters = {
    checked_ids: Number(state.checked_ids || 0),
    profiles_found: Number(state.profiles_found || 0),
    profiles_missing: Number(state.profiles_missing || 0),
    profiles_queued: Number(state.profiles_queued || 0),
    profiles_archived: Number(state.profiles_archived || 0),
    profiles_duplicate: Number(state.profiles_duplicate || 0),
    profiles_invalid: Number(state.profiles_invalid || 0),
    profiles_restricted: Number(state.profiles_restricted || 0)
  };
  console.log("Starting monotonic profile scan at player ID " + playerID +
    "; target=" + VALID_PROFILES_PER_RUN + " new valid profiles; scan bound=" + MAX_IDS_PER_RUN + " IDs.");
  let idsCheckedThisRun = 0;
  let validProfilesQueuedThisRun = 0;
  let missingSkippedThisRun = 0;
  let invalidSkippedThisRun = 0;
  while (validProfilesQueuedThisRun < VALID_PROFILES_PER_RUN && idsCheckedThisRun < MAX_IDS_PER_RUN) {
    if (playerID > 999999999999) throw new Error("Geometry Dash player-ID cursor exceeded the supported 12-digit range.");
    let outcome;
    try { outcome = await processPlayerID(String(playerID), counters); }
    catch (error) {
      console.error("Profile " + playerID + " was not advanced; the same ID will be retried next run:", error);
      break;
    }
    counters.checked_ids += 1;
    idsCheckedThisRun += 1;
    if (outcome === "queued-for-archive") validProfilesQueuedThisRun += 1;
    if (outcome === "no-public-profile") missingSkippedThisRun += 1;
    if (String(outcome).startsWith("invalid-public-profile:")) invalidSkippedThisRun += 1;
    const nextID = playerID + 1;
    await saveCursor(playerID, nextID, { ...counters, last_outcome: outcome });
    console.log("PROFILE_SCAN " + playerID + ": " + outcome + "; next=" + nextID + ".");
    playerID = nextID;
    await pause(REQUEST_DELAY_MS);
  }
  console.log("PROFILE_SCAN_SUMMARY " + JSON.stringify({
    nextPlayerID: playerID, idsCheckedThisRun, validProfilesQueuedThisRun,
    missingSkippedThisRun, invalidSkippedThisRun,
    targetValidProfiles: VALID_PROFILES_PER_RUN,
    scanBoundReached: idsCheckedThisRun >= MAX_IDS_PER_RUN &&
      validProfilesQueuedThisRun < VALID_PROFILES_PER_RUN,
    ...counters
  }));
}
await main();
