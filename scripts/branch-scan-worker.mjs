// Durable GDLA branch-scan worker.
import { fetchBoomlingsLevelPage, fetchBoomlingsUser } from "./boomlings-api.mjs";
// Runs on GitHub-hosted runners. All crawl state is checkpointed in Supabase,
// so a runner timeout or a closed browser does not lose the scan.
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_KEY) throw new Error("Missing Supabase worker configuration.");

const BASE = SUPABASE_URL.replace(/\/+$/, "") + "/rest/v1/";
const HEADERS = {
  apikey: SUPABASE_KEY,
  ...(SUPABASE_KEY.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + SUPABASE_KEY }),
  accept: "application/json",
};
const JOB_LEASE_MS = 10 * 60 * 1000;
const CHUNK_BUDGET_MS = 210 * 1000;
const MAX_PROFILES = 20;
const MAX_DEPTH = 3;
const MAX_LEVELS_PER_PROFILE = 20;
const COMMENT_PAGE_SIZE = 20;
const MAX_COMMENT_PAGES = 5;
const RECONCILE_BATCH_SIZE = 12;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, options = {}) {
  const response = await fetch(BASE + path, {
    ...options,
    headers: { ...HEADERS, ...(options.headers || {}) },
    signal: options.signal || AbortSignal.timeout(25000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error("Supabase REST HTTP " + response.status + ": " + text.slice(0, 350));
  }
  if (!text) return [];
  try { return JSON.parse(text); }
  catch { throw new Error("Supabase returned invalid JSON."); }
}

function query(values) {
  return new URLSearchParams(values).toString();
}

async function claimJob() {
  const rows = await request("rpc/gdla_claim_archive_job", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      p_job_type: "branch_scan",
      p_now: Date.now(),
      p_lease_ms: JOB_LEASE_MS,
    }),
  });
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}
async function saveJob(job, state, progress, status = "running", error = null) {
  const now = Date.now();
  const patch = {
    state_json: state,
    progress_json: progress,
    status,
    error,
    updated_at: now,
    lease_until: status === "running" ? now + JOB_LEASE_MS : null,
    ...(status === "completed" || status === "failed" || status === "cancelled" ? { finished_at: now } : {}),
  };
  await request("branch_scan_jobs?id=eq." + encodeURIComponent(job.id) + "&job_type=eq.branch_scan", {
    method: "PATCH",
    headers: { "content-type": "application/json", prefer: "return=minimal" },
    body: JSON.stringify(patch),
  });
}

async function gdb(path) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch("https://gdbrowser.com/api" + path, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(20000),
      });
      const text = await response.text();
      if (!response.ok) throw new Error("GDBrowser HTTP " + response.status + ": " + text.slice(0, 180));
      const data = JSON.parse(text);
      if (!data || data.error || data === -1 || data === "-1") throw new Error("GDBrowser returned no profile data.");
      return data;
    } catch (error) {
      lastError = error;
      if (attempt < 2) await pause(500 * (attempt + 1));
    }
  }
  throw lastError || new Error("GDBrowser is unavailable.");
}

function asArray(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.levels)) return data.levels;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data?.results)) return data.results;
  return [];
}

function normalizeLevel(item, profile) {
  if (!item || typeof item !== "object") return null;
  const id = String(item.id ?? item.levelID ?? "");
  const likes = Number(item.likes || 0);
  if (!/^[0-9]{1,12}$/.test(id) || !Number.isFinite(likes)) return null;
  return {
    id,
    name: String(item.name || item.title || "").slice(0, 500),
    title: String(item.name || item.title || "").slice(0, 500),
    likes: item.disliked ? -Math.abs(likes) : likes,
    author: String(item.author || item.creator || profile.name || "").slice(0, 200),
    description: String(item.description || "").slice(0, 4000),
    playerID: String(item.playerID || profile.playerID || "").slice(0, 32),
    accountID: String(item.accountID || profile.accountID || "").slice(0, 32),
    difficulty: String(item.difficultyFace || item.difficulty || "").slice(0, 40),
    length: String(item.length || "").slice(0, 20),
    stars: Number(item.stars || 0),
    gameVersion: String(item.gameVersion || ""),
    downloads: Number(item.downloads || 0),
    version: Number(item.version || 1),
    officialSong: Number(item.officialSong || 0),
    customSong: String(item.customSong || "0"),
    twoPlayer: Boolean(item.twoPlayer),
    auto: String(item.difficultyFace || "").toLowerCase() === "auto",
    verifiedCoins: Boolean(item.verifiedCoins),
    starsRequested: Number(item.starsRequested || 0),
    epicValue: Number(item.epicValue || 0),
    demonType: Number(item.demonType || 0),
    objects: Number(item.objects || 0),
    timestamp: Number(item.timestamp || 0),
    uploadDate: String(item.uploadDate || item.uploaded || item.date || item.createdAt || ""),
    submissionMethod: "branch-comment",
  };
}

async function resolveProfile(item) {
  const identifier = item.kind === "profileAccount" ? item.id : item.name;
  let data = null;
  let boomlingsError = null;
  try {
    data = await fetchBoomlingsUser(identifier, {
      kind: item.kind === "profileAccount" ? "account" : "name",
    });
  } catch (error) {
    boomlingsError = error;
  }
  if (!data) {
    try {
      data = await gdb("/profile/" + encodeURIComponent(identifier));
    } catch (error) {
      throw new Error("Geometry Dash profile lookup failed (" +
        String(boomlingsError?.message || "Boomlings did not return a user") +
        "); GDBrowser fallback failed (" + String(error?.message || error) + ").");
    }
  }
  const playerID = String(data.playerID || data.playerId || data.id || "");
  if (!/^[0-9]{1,12}$/.test(playerID)) throw new Error("Could not resolve profile " + identifier + ".");
  return {
    playerID,
    name: String(data.username || data.name || data.author || identifier).slice(0, 100),
    accountID: String(data.accountID || data.accountId || "").slice(0, 32),
  };
}

async function fetchProfileLevelPage(profile, page, searchMode = "player") {
  let boomlingsError = null;
  try {
    const result = await fetchBoomlingsLevelPage(profile.playerID, page);
    return {
      rows: result.rows.map((row) => ({ ...row, author: row.author || profile.name,
        accountID: row.accountID || profile.accountID })),
      searchMode: "boomlings",
      hasMore: result.hasMore,
    };
  } catch (error) {
    boomlingsError = error;
  }

  const accountID = String(profile.accountID || "");
  const hasAccountID = /^[1-9][0-9]{0,11}$/.test(accountID);
  const creatorPath = hasAccountID
    ? "/search/*?creators=" + encodeURIComponent(accountID) + "&count=500&page=" + page
    : "";
  try {
    if (searchMode === "creators" && creatorPath) {
      const data = await gdb(creatorPath);
      const rows = asArray(data);
      return { rows, searchMode: "creators", hasMore: rows.length >= 10 };
    }
    const data = await gdb("/search/" + encodeURIComponent(profile.playerID) +
      "?user=1&count=500&page=" + page);
    const rows = asArray(data);
    if (rows.length || !creatorPath) {
      return { rows, searchMode: "player", hasMore: rows.length >= 10 };
    }
    const creatorData = await gdb(creatorPath);
    const creatorRows = asArray(creatorData);
    return { rows: creatorRows, searchMode: "creators", hasMore: creatorRows.length >= 10 };
  } catch (error) {
    throw new Error("Boomlings creator-level lookup failed (" +
      String(boomlingsError?.message || boomlingsError) +
      "); GDBrowser fallback failed (" + String(error?.message || error) + ").");
  }
}

async function fetchProfileLevels(item) {
  const profile = await resolveProfile(item);
  const levels = new Map();
  let searchMode = "player";
  for (let page = 0; page < Math.ceil(MAX_LEVELS_PER_PROFILE / 10); page++) {
    const pageResult = await fetchProfileLevelPage(profile, page, searchMode);
    searchMode = pageResult.searchMode;
    const rows = pageResult.rows.map((entry) => normalizeLevel(entry, profile)).filter(Boolean);
    if (!rows.length) break;
    for (const level of rows) {
      if (!levels.has(level.id)) levels.set(level.id, level);
      if (levels.size >= MAX_LEVELS_PER_PROFILE) break;
    }
    if (!(pageResult.hasMore ?? (rows.length >= 10)) || levels.size >= MAX_LEVELS_PER_PROFILE) break;
    await pause(800);
  }
  return { profile, levels: [...levels.values()] };
}

// getGJComments21 returns records separated by pipes. Each comment record
// contains key 3 (player ID), key 6 (message ID followed by username),
// and key 16 (account ID). See boomlings.dev comment response examples.
function parseCommenters(text) {
  const records = String(text || "").split("|").filter((record) => record && !record.startsWith("#"));
  const commenters = [];
  for (const record of records) {
    const parts = record.split("~");
    let playerID = "", username = "", accountID = "";
    for (let index = 0; index < parts.length - 1; index++) {
      const key = parts[index];
      if (key === "3") playerID = String(parts[index + 1] || "");
      if (key === "6") username = String(parts[index + 2] || "").trim();
      if (key === "16") accountID = String(parts[index + 1] || "").split("#", 1)[0];
    }
    if (username || /^[0-9]{1,12}$/.test(accountID)) {
      commenters.push({ username: username.slice(0, 100), playerID, accountID });
    }
  }
  return { records, commenters };
}

async function fetchCommentPage(levelID, page) {
  let primaryError;
  try {
    const body = new URLSearchParams({
      levelID,
      page: String(page),
      count: String(COMMENT_PAGE_SIZE),
      total: "0",
      mode: "0",
      secret: "Wmfd2893gb7",
      gameVersion: "22",
      binaryVersion: "51",
    });
    const response = await fetch("https://www.boomlings.com/database/getGJComments21.php", {
      method: "POST",
      headers: { "user-agent": "", "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    if (!response.ok || !text || text.trim() === "-1") {
      throw new Error("Boomlings comments endpoint returned HTTP " + response.status +
        (text.trim() ? " (" + text.trim().slice(0, 80) + ")" : " with an empty response") + ".");
    }
    const parsed = parseCommenters(text);
    return {
      commenters: parsed.commenters,
      hasMore: parsed.records.length >= COMMENT_PAGE_SIZE,
      returned: parsed.records.length,
      source: "Boomlings",
    };
  } catch (error) {
    primaryError = error;
  }

  try {
    const response = await fetch("https://gdbrowser.com/api/comments/" + encodeURIComponent(levelID) +
      "?page=" + page + "&count=" + COMMENT_PAGE_SIZE, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(20000),
      });
    // GDBrowser explicitly uses HTTP 204 with an empty body when a level has
    // no comments. This is a successful empty page, not a JSON parse failure.
    if (response.status === 204) {
      return { commenters: [], hasMore: false, returned: 0, source: "GDBrowser" };
    }
    const responseText = await response.text();
    if (!response.ok) {
      throw new Error("GDBrowser comments endpoint returned HTTP " + response.status +
        (responseText.trim() ? " (" + responseText.trim().slice(0, 100) + ")" : "") + ".");
    }
    if (!responseText.trim()) throw new Error("GDBrowser comments endpoint returned an empty non-204 response.");
    let data;
    try { data = JSON.parse(responseText); }
    catch { throw new Error("GDBrowser comments endpoint returned invalid JSON."); }
    const raw = Array.isArray(data) ? data
      : Array.isArray(data?.comments) ? data.comments
      : Array.isArray(data?.data) ? data.data
      : Array.isArray(data?.results) ? data.results
      : [];
    const byIdentity = new Map();
    for (const comment of raw) {
      if (!comment || typeof comment !== "object") continue;
      const commenter = {
        username: String(comment.username || comment.name || comment.user?.username || "").trim().slice(0, 100),
        playerID: String(comment.playerID || comment.playerId || comment.userID || comment.user?.playerID || ""),
        accountID: String(comment.accountID || comment.accountId || comment.user?.accountID || "").split("#", 1)[0],
      };
      if (!commenter.username && !/^[0-9]{1,12}$/.test(commenter.accountID)) continue;
      const key = commenter.accountID || commenter.playerID || commenter.username.toLowerCase();
      if (!byIdentity.has(key)) byIdentity.set(key, commenter);
    }
    const commenters = [...byIdentity.values()];
    return {
      commenters,
      hasMore: raw.length >= COMMENT_PAGE_SIZE,
      returned: raw.length,
      source: "GDBrowser",
    };
  } catch (fallbackError) {
    throw new Error("Boomlings comment lookup failed (" + String(primaryError?.message || primaryError) +
      "); GDBrowser fallback failed (" + String(fallbackError?.message || fallbackError) + ").");
  }
}

function emptyState(profiles) {
  const profileQueue = [];
  const queuedProfileKeys = {};
  for (const item of profiles) {
    const key = String(item.name || item.id || "").toLowerCase();
    if (key && !queuedProfileKeys[key]) {
      queuedProfileKeys[key] = true;
      profileQueue.push({ item, depth: 0, attempts: 0 });
    }
  }
  return {
    phase: "discover",
    profileQueue,
    queuedProfileKeys,
    processedProfileKeys: {},
    scannedPlayerIDs: {},
    commentQueue: [],
    queuedCommentPages: {},
    levelsById: {},
    levelOrder: [],
    profilesScanned: 0,
    levelsDiscovered: 0,
    commentsScanned: 0,
    commentPagesRead: 0,
    commentPagesFailed: 0,
    commentSources: {},
    warnings: [],
    reconcileOffset: 0,
    summary: { added: 0, duplicates: 0, alreadyArchived: 0, deferred: 0, unverified: 0 },
  };
}

function addWarning(state, message) {
  if (state.warnings.length < 30) state.warnings.push(String(message).slice(0, 220));
}

function addProfileTask(state, item, depth) {
  if (depth > MAX_DEPTH) return;
  const key = String(item.name || item.id || "").trim().toLowerCase();
  if (!key || state.queuedProfileKeys[key] || state.profileQueue.length + state.profilesScanned >= MAX_PROFILES) return;
  state.queuedProfileKeys[key] = true;
  state.profileQueue.push({ item, depth, attempts: 0 });
}

function addCommentTask(state, id, depth) {
  const key = String(id) + ":0";
  if (state.queuedCommentPages[key]) return;
  state.queuedCommentPages[key] = true;
  state.commentQueue.push({ id: String(id), depth, page: 0, attempts: 0 });
}

function progressFor(state, status, detail = "") {
  return {
    phase: state.phase,
    profilesScanned: state.profilesScanned,
    levelsDiscovered: Array.isArray(state.levelOrder) ? state.levelOrder.length : Object.keys(state.levelsById || {}).length,
    levelsChecked: Number(state.reconcileOffset || 0),
    commentsScanned: state.commentsScanned,
    commentPagesRead: Number(state.commentPagesRead || 0),
    commentPagesFailed: Number(state.commentPagesFailed || 0),
    commentSources: state.commentSources || {},
    queuedProfiles: state.profileQueue.length,
    queuedCommentPages: state.commentQueue.length,
    warnings: state.warnings.slice(0, 10),
    summary: state.summary,
    status,
    detail: String(detail).slice(0, 180),
  };
}

async function archiveMetadata(id) {
  const identifier = "gd-level-archive-" + id;
  const response = await fetch("https://archive.org/metadata/" + encodeURIComponent(identifier), {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(18000),
  });
  if (response.status === 404) return { verified: true, archived: false, identifier };
  if (!response.ok) return { verified: false, archived: false, identifier, error: "Internet Archive HTTP " + response.status };
  const data = await response.json();
  if (data?.is_dark === true || Number(data?.is_dark) === 1) {
    return { verified: false, archived: false, identifier, error: "Internet Archive item is dark/restricted" };
  }
  // Internet Archive MDAPI returns an empty array (and some legacy paths
  // return an empty object) when an item does not exist. That is a verified
  // negative result, not a malformed metadata record.
  if (Array.isArray(data) && data.length === 0) {
    return { verified: true, archived: false, identifier };
  }
  if (data && typeof data === "object" && !Array.isArray(data) && Object.keys(data).length === 0) {
    return { verified: true, archived: false, identifier };
  }
  if (!Array.isArray(data?.files)) {
    return { verified: false, archived: false, identifier, error: "Archive metadata did not include a file list" };
  }
  const versionPattern = new RegExp("(?:^|-)"+id+"(?:-v[1-9][0-9]*)?\\.gdlvl$", "i");
  const archived = data.files.some((file) =>
    typeof file?.name === "string" && (versionPattern.test(file.name) || file.name === id + ".gdlvl"));
  return { verified: true, archived, identifier };
}
async function existingLevelRows(ids) {
  if (!ids.length) return [];
  const params = query({
    select: "level_id,status,metadata_json",
    level_id: "in.(" + ids.join(",") + ")",
  });
  return await request("levels?" + params);
}

async function countPending() {
  const response = await fetch(BASE + "levels?select=level_id&status=eq.pending&limit=1", {
    method: "HEAD",
    headers: { ...HEADERS, prefer: "count=exact" },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error("Could not count pending archive rows (HTTP " + response.status + ").");
  const range = response.headers.get("content-range") || "";
  const match = range.match(/\/(\d+)$/);
  if (!match) throw new Error("Supabase did not return a verifiable pending-row count.");
  return Number(match[1]);
}

async function reconcileBatch(job, state, entries, deadline) {
  const ids = entries.map((level) => level.id);
  const [existingRows, archiveResults] = await Promise.all([
    existingLevelRows(ids),
    Promise.all(entries.map((level) => archiveMetadata(level.id))),
  ]);
  const existing = new Map(existingRows.map((row) => [String(row.level_id), row]));
  const insertRows = [];
  const markUploaded = [];
  for (let index = 0; index < entries.length; index++) {
    const level = entries[index];
    const archive = archiveResults[index];
    const prior = existing.get(level.id);
    if (!archive.verified) {
      state.summary.unverified++;
      addWarning(state, "Could not verify Internet Archive status for level " + level.id + ": " + archive.error);
      continue;
    }
    if (archive.archived) {
      state.summary.alreadyArchived++;
      if (prior?.status === "pending" && prior?.metadata_json?.archiveUpdateCheck !== true) {
        markUploaded.push({ id: level.id, identifier: archive.identifier });
      }
      continue;
    }
    if (prior) {
      state.summary.duplicates++;
      continue;
    }
    insertRows.push({
      level_id: level.id,
      source_url: "https://gdbrowser.com/" + level.id,
      status: "pending",
      submitted_at: Date.now(),
      title: level.name || level.title || null,
      likes: Math.trunc(Number(level.likes || 0)),
      metadata_json: {
        name: level.name || level.title || "",
        author: level.author || "",
        description: level.description || "",
        playerID: level.playerID || "",
        accountID: level.accountID || "",
        difficulty: level.difficulty || "",
        length: level.length || "",
        stars: Number(level.stars || 0),
        gameVersion: String(level.gameVersion || ""),
        downloads: Number(level.downloads || 0),
        version: Number(level.version || 1),
        officialSong: Number(level.officialSong || 0),
        customSong: String(level.customSong || "0"),
        twoPlayer: Boolean(level.twoPlayer),
        auto: Boolean(level.auto),
        verifiedCoins: Boolean(level.verifiedCoins),
        starsRequested: Number(level.starsRequested || 0),
        epicValue: Number(level.epicValue || 0),
        demonType: Number(level.demonType || 0),
        objects: Number(level.objects || 0),
        timestamp: Number(level.timestamp || 0),
        uploadDate: String(level.uploadDate || ""),
        submissionMethod: "branch-comment",
        branchJobId: job.id,
      },
    });
  }

  for (const item of markUploaded) {
    const now = Date.now();
    const params = query({ level_id: "eq." + item.id, status: "eq.pending" });
    await request("levels?" + params, {
      method: "PATCH",
      headers: { "content-type": "application/json", prefer: "return=minimal" },
      body: JSON.stringify({
        status: "uploaded",
        archive_identifier: item.identifier,
        archive_url: "https://archive.org/details/" + item.identifier,
        archived_at: now,
        last_checked_at: now,
        last_error: null,
      }),
    });
  }

  if (insertRows.length) {
    const currentPending = await countPending();
    const available = Math.max(0, 10000 - currentPending);
    const batch = insertRows.slice(0, available);
    state.summary.deferred += insertRows.length - batch.length;
    if (batch.length) {
      const params = query({ on_conflict: "level_id" });
      const inserted = await request("levels?" + params, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          prefer: "resolution=ignore-duplicates,return=representation",
        },
        body: JSON.stringify(batch),
      });
      state.summary.added += Array.isArray(inserted) ? inserted.length : 0;
      state.summary.duplicates += batch.length - (Array.isArray(inserted) ? inserted.length : 0);
    }
  }
  state.reconcileOffset += entries.length;
  return state;
}

async function processJob(job) {
  const state = job.state_json && typeof job.state_json === "object"
    ? job.state_json : emptyState(job.requested_profiles || []);
  if (!Number.isFinite(Number(state.commentPagesRead))) state.commentPagesRead = 0;
  if (!Number.isFinite(Number(state.commentPagesFailed))) state.commentPagesFailed = 0;
  if (!state.commentSources || typeof state.commentSources !== "object") state.commentSources = {};
  if (!state.levelsById || typeof state.levelsById !== "object") state.levelsById = {};
  // Older durable jobs stored only levelsById. Rebuild the stable discovery
  // order once so incremental reconciliation can safely resume them.
  if (!Array.isArray(state.levelOrder)) state.levelOrder = Object.keys(state.levelsById);
  state.levelOrder = state.levelOrder.filter((id) => state.levelsById[id]);
  if (!Number.isFinite(Number(state.reconcileOffset))) state.reconcileOffset = 0;
  if (!Number.isFinite(Number(state.reconcileRetryAt))) state.reconcileRetryAt = 0;
  const deadline = Date.now() + CHUNK_BUDGET_MS;
  let detail = "Resuming saved branch scan.";
  let operations = 0;

  while (Date.now() < deadline) {
    // Do not wait for the full comment crawl to finish before adding levels.
    // Reconcile each batch as soon as enough profiles have yielded discoveries.
    const pendingDiscovered = state.levelOrder.length - state.reconcileOffset;
    if (state.phase === "discover" && pendingDiscovered >= RECONCILE_BATCH_SIZE &&
        Date.now() >= Number(state.reconcileRetryAt || 0)) {
      const allDiscovered = state.levelOrder.map((id) => state.levelsById[id]).filter(Boolean);
      const batch = allDiscovered.slice(state.reconcileOffset, state.reconcileOffset + RECONCILE_BATCH_SIZE);
      try {
        await reconcileBatch(job, state, batch, deadline);
        state.reconcileRetryAt = 0;
        detail = "Added/checked " + state.reconcileOffset + " of " + state.levelOrder.length +
          " discovered levels while comment discovery continues.";
        await saveJob(job, state, progressFor(state, "running", detail));
        operations++;
        continue;
      } catch (error) {
        addWarning(state, "Incremental archive check batch failed and will retry: " + String(error?.message || error));
        state.reconcileRetryAt = Date.now() + 15000;
        await saveJob(job, state, progressFor(state, "running", "Archive check temporarily unavailable; continuing discovery and retrying shortly."));
      }
    }

    const profileTaskIndex = state.phase === "discover"
      ? state.profileQueue.findIndex((task) => Number(task.nextAttemptAt || 0) <= Date.now())
      : -1;
    if (state.phase === "discover" && profileTaskIndex >= 0) {
      const task = state.profileQueue[profileTaskIndex];
      try {
        const result = await fetchProfileLevels(task.item);
        const playerKey = String(result.profile.playerID);
        state.profileQueue.splice(profileTaskIndex, 1);
        if (!state.scannedPlayerIDs[playerKey]) {
          state.scannedPlayerIDs[playerKey] = true;
          state.profilesScanned++;
          for (const level of result.levels) {
            if (!state.levelsById[level.id]) {
              state.levelsById[level.id] = level;
              state.levelOrder.push(level.id);
              state.levelsDiscovered++;
            }
            addCommentTask(state, level.id, task.depth);
          }
        }
        state.processedProfileKeys[String(task.item.name || task.item.id || "").toLowerCase()] = true;
        detail = "Read public levels for " + result.profile.name + ".";
      } catch (error) {
        state.profileQueue.splice(profileTaskIndex, 1);
        const attempts = Number(task.attempts || 0) + 1;
        const retryTask = { ...task, attempts };
        if (attempts >= 3) {
          retryTask.attempts = 0;
          retryTask.nextAttemptAt = Date.now() + 5 * 60 * 1000;
          addWarning(state, "Profile lookup for " + String(task.item.name || task.item.id) +
            " is temporarily unavailable; the profile remains queued: " + String(error?.message || error));
        } else {
          retryTask.nextAttemptAt = Date.now() + 1000;
        }
        state.profileQueue.push(retryTask);
        detail = "Profile lookup failed temporarily; discovery will retry without discarding the profile.";
      }
      await saveJob(job, state, progressFor(state, "running", detail));
      operations++;
      continue;
    }

    const commentTaskIndex = state.phase === "discover"
      ? state.commentQueue.findIndex((task) => Number(task.nextAttemptAt || 0) <= Date.now())
      : -1;
    if (state.phase === "discover" && commentTaskIndex >= 0) {
      const task = state.commentQueue[commentTaskIndex];
      try {
        const page = await fetchCommentPage(task.id, task.page);
        state.commentQueue.splice(commentTaskIndex, 1);
        state.commentsScanned += page.commenters.length;
        state.commentPagesRead++;
        const source = String(page.source || "unknown");
        state.commentSources[source] = Number(state.commentSources[source] || 0) + 1;
        if (task.depth < MAX_DEPTH) {
          for (const commenter of page.commenters) {
            if (commenter.username) addProfileTask(state, { kind: "profile", name: commenter.username }, task.depth + 1);
            else if (/^[0-9]{1,12}$/.test(commenter.accountID)) {
              addProfileTask(state, { kind: "profileAccount", id: commenter.accountID }, task.depth + 1);
            }
          }
        }
        if (page.hasMore && task.page + 1 < MAX_COMMENT_PAGES) {
          const key = task.id + ":" + (task.page + 1);
          if (!state.queuedCommentPages[key]) {
            state.queuedCommentPages[key] = true;
            state.commentQueue.push({ id: task.id, depth: task.depth, page: task.page + 1, attempts: 0 });
          }
        }
        detail = "Read comments page " + (task.page + 1) + " for level " + task.id + ".";
      } catch (error) {
        state.commentQueue.splice(commentTaskIndex, 1);
        const attempts = Number(task.attempts || 0) + 1;
        const retryTask = { ...task, attempts };
        if (attempts >= 3) {
          retryTask.attempts = 0;
          retryTask.nextAttemptAt = Date.now() + 5 * 60 * 1000;
          state.commentPagesFailed++;
          addWarning(state, "Comments for level " + task.id +
            " are temporarily unavailable; page " + task.page + " remains queued: " + String(error?.message || error));
        } else {
          retryTask.nextAttemptAt = Date.now() + 1000;
        }
        state.commentQueue.push(retryTask);
        detail = "Comment lookup failed temporarily; the page remains queued for retry.";
      }
      await saveJob(job, state, progressFor(state, "running", detail));
      operations++;
      await pause(1000);
      continue;
    }

    if (state.phase === "discover" && (state.profileQueue.length || state.commentQueue.length)) {
      const nextRetryAt = Math.min(
        ...[...state.profileQueue, ...state.commentQueue]
          .map((task) => Number(task.nextAttemptAt || 0))
          .filter((value) => value > Date.now())
      );
      await saveJob(job, state, progressFor(state, "queued",
        "Public discovery is paused for upstream retry" +
        (Number.isFinite(nextRetryAt) ? " until " + new Date(nextRetryAt).toISOString() : "") +
        "; saved profiles and comment pages have been preserved."),
        "queued");
      return { status: "queued", state };
    }

    if (state.phase === "discover") {
      state.phase = "reconcile";
      await saveJob(job, state, progressFor(state, "running", "Public discovery complete; checking archive duplicates."));
      continue;
    }

    if (state.phase === "reconcile") {
      const allLevels = state.levelOrder.map((id) => state.levelsById[id]).filter(Boolean);
      if (state.reconcileOffset >= allLevels.length) {
        if (allLevels.length === 0) {
          await saveJob(job, state, progressFor(state, "failed", "No public levels could be discovered."), "failed",
            state.warnings.slice(0, 5).join(" | ") || "No public levels could be discovered.");
          return { status: "failed", state };
        }
        await saveJob(job, state, progressFor(state, "completed", "Branch scan completed."), "completed");
        return { status: "completed", state };
      }
      const batch = allLevels.slice(state.reconcileOffset, state.reconcileOffset + RECONCILE_BATCH_SIZE);
      try {
        await reconcileBatch(job, state, batch, deadline);
        detail = "Checked " + Math.min(state.reconcileOffset, allLevels.length) + " of " + allLevels.length + " discovered levels against Supabase and the Internet Archive.";
      } catch (error) {
        addWarning(state, "Archive duplicate check batch failed: " + String(error?.message || error));
        // Do not advance the cursor when the DB/Archive check cannot be trusted.
        await saveJob(job, state, progressFor(state, "running", "Retrying archive duplicate checks."));
        await pause(3000);
        continue;
      }
      await saveJob(job, state, progressFor(state, "running", detail));
      operations++;
      continue;
    }

    throw new Error("Unknown branch scan phase: " + String(state.phase));
  }

  await saveJob(job, state, progressFor(state, "queued", "Checkpoint saved. The next hosted worker will resume this scan."), "queued");
  console.log("Checkpointed branch job " + job.id + " after " + operations + " operations.");
  return { status: "queued", state };
}

async function runWorker(workerNumber) {
  const job = await claimJob();
  if (!job) {
    console.log("Worker " + workerNumber + ": no queued or expired branch scan jobs.");
    return;
  }
  console.log("Worker " + workerNumber + " claimed durable branch scan job " + job.id + ".");
  try {
    const result = await processJob(job);
    const state = result?.state || {};
    console.log("Branch-scan job " + job.id + " saved as " + String(result?.status || "unknown") +
      "; profiles=" + Number(state.profilesScanned || 0) +
      "; levels=" + Number(state.levelsDiscovered || 0) +
      "; comments=" + Number(state.commentsScanned || 0) +
      "; commentPagesRead=" + Number(state.commentPagesRead || 0) +
      "; commentPagesFailed=" + Number(state.commentPagesFailed || 0) +
      "; commentSources=" + JSON.stringify(state.commentSources || {}) +
      "; added=" + Number(state.summary?.added || 0) +
      "; duplicates=" + Number(state.summary?.duplicates || 0) +
      "; alreadyArchived=" + Number(state.summary?.alreadyArchived || 0) +
      "; deferred=" + Number(state.summary?.deferred || 0) +
      "; unverified=" + Number(state.summary?.unverified || 0) +
      "; checked=" + Number(state.reconcileOffset || 0) +
      "; warnings=" + (Array.isArray(state.warnings) ? state.warnings.length : 0) +
      "; warningSamples=" + JSON.stringify((Array.isArray(state.warnings) ? state.warnings : []).slice(0, 5)) + ".");
  } catch (error) {
    const state = job.state_json && typeof job.state_json === "object"
      ? job.state_json
      : emptyState(job.requested_profiles || []);
    addWarning(state, String(error?.message || error));
    await saveJob(job, state,
      progressFor(state, "queued", "Worker error; checkpoint retained for retry."),
      "queued",
      String(error?.message || error).slice(0, 400));
    console.error("Branch worker error; job remains resumable:", error);
  }
}

async function main() {
  const requested = Number(process.env.WORKER_COUNT || 1);
  const workerCount = Number.isFinite(requested)
    ? Math.max(1, Math.min(10, Math.floor(requested)))
    : 1;
  console.log("Starting " + workerCount + " branch scan worker(s).");
  const results = await Promise.all(Array.from({ length: workerCount }, async (_, index) => {
    try {
      await runWorker(index + 1);
      return null;
    } catch (error) {
      console.error("Worker " + (index + 1) + " failed before processing a job:", error);
      return error;
    }
  }));
  const failures = results.filter(Boolean);
  if (failures.length) {
    throw new Error(failures.length + " worker(s) could not claim a job.");
  }
}
await main();
