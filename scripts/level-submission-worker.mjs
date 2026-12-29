// Durable server-side ID/profile submission worker.
import { fetchBoomlingsLevelById, fetchBoomlingsLevelPage, fetchBoomlingsUser } from "./boomlings-api.mjs";
// It prefers the official public Geometry Dash metadata API, retains GDBrowser
// as a metadata fallback, checks Supabase + Internet Archive, and
// commits queue rows in small checkpointed batches. Browser lifetime is irrelevant.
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
const MAX_LEVELS_PER_PROFILE = 10000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, options = {}) {
  const response = await fetch(BASE + path, {
    ...options,
    headers: { ...HEADERS, ...(options.headers || {}) },
    signal: options.signal || AbortSignal.timeout(25000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error("Supabase REST HTTP " + response.status + ": " + text.slice(0, 350));
  if (!text) return [];
  try { return JSON.parse(text); }
  catch { throw new Error("Supabase returned invalid JSON."); }
}

function query(values) { return new URLSearchParams(values).toString(); }

async function claimJob() {
  const rows = await request("rpc/gdla_claim_archive_job", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      p_job_type: "level_submission",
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
  await request("branch_scan_jobs?id=eq." + encodeURIComponent(job.id) + "&job_type=eq.level_submission", {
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
      if (!data || data.error || data === -1 || data === "-1") throw new Error("GDBrowser returned no data.");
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

function normalizeLevel(item, profile, submissionMethod) {
  if (!item || typeof item !== "object") return null;
  const id = String(item.id ?? item.levelID ?? "");
  const likes = Number(item.likes || 0);
  if (!/^[0-9]{1,12}$/.test(id) || !Number.isFinite(likes)) return null;
  const difficulty = String(item.difficultyFace || item.difficulty || "");
  return {
    id,
    name: String(item.name || item.title || ""),
    title: String(item.name || item.title || ""),
    likes: item.disliked ? -Math.abs(likes) : likes,
    author: String(item.author || item.creator || profile?.name || ""),
    description: String(item.description || ""),
    playerID: String(item.playerID || profile?.playerID || ""),
    accountID: String(item.accountID || profile?.accountID || ""),
    difficulty,
    length: String(item.length || ""),
    stars: Number(item.stars || 0),
    gameVersion: String(item.gameVersion || ""),
    downloads: Number(item.downloads || 0),
    version: Number(item.version || 1),
    officialSong: Number(item.officialSong || 0),
    customSong: String(item.customSong || "0"),
    twoPlayer: Boolean(item.twoPlayer),
    auto: difficulty.toLowerCase() === "auto",
    verifiedCoins: Boolean(item.verifiedCoins),
    starsRequested: Number(item.starsRequested || 0),
    epicValue: Number(item.epicValue || 0),
    demonType: Number(item.demonType || 0),
    objects: Number(item.objects || 0),
    timestamp: Number(item.timestamp || 0),
    uploadDate: String(item.uploadDate || item.uploaded || item.date || item.createdAt || ""),
    submissionMethod,
  };
}

function emptyState(items, requesterHash) {
  return {
    phase: "discover",
    requesterHash,
    inputQueue: items.map((item) => ({ item, attempts: 0 })),
    currentProfile: null,
    profilesScanned: 0,
    inputsProcessed: 0,
    levelsDiscovered: 0,
    warnings: [],
    summary: { added: 0, duplicates: 0, alreadyArchived: 0, updateChecksQueued: 0, deferred: 0, unverified: 0 },
  };
}

function addWarning(state, message) {
  if (state.warnings.length < 30) state.warnings.push(String(message).slice(0, 220));
}

function progressFor(state, status, detail = "") {
  const current = state.currentProfile?.profile?.name || "";
  return {
    phase: state.phase,
    inputsProcessed: state.inputsProcessed,
    inputsTotal: state.inputsTotal,
    profilesScanned: state.profilesScanned,
    levelsDiscovered: state.levelsDiscovered,
    currentProfile: current,
    queuedInputs: state.inputQueue.length,
    warnings: state.warnings.slice(0, 10),
    summary: state.summary,
    status,
    detail: String(detail).slice(0, 200),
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
  return { verified: true, archived, identifier, metadata: data.metadata || {} };
}
async function existingLevelRows(ids) {
  if (!ids.length) return [];
  const params = query({ select: "level_id,status,submitted_at,metadata_json", level_id: "in.(" + ids.join(",") + ")" });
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

function queueMetadataForLevel(level, archive = null, isUpdateCheck = false) {
  return {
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
    submissionMethod: level.submissionMethod || "manual-id",
    ...(isUpdateCheck ? {
      archiveUpdateCheck: true,
      archiveUpdateQueuedAt: Date.now(),
      archiveUpdatePreviousDescription: String(archive?.metadata?.description || "").slice(0, 4000)
    } : {})
  };
}

function buildLevelQueueRow(level, prior, archive, isUpdateCheck) {
  return {
    source_url: "https://gdbrowser.com/" + level.id,
    status: "pending",
    submitted_at: prior?.submitted_at || Date.now(),
    title: level.name || level.title || null,
    likes: Math.trunc(Number(level.likes || 0)),
    level_data: null,
    metadata_json: queueMetadataForLevel(level, archive, isUpdateCheck),
    last_checked_at: null,
    last_error: isUpdateCheck
      ? "Archive update check queued; the latest playable data will be compared with the current IA version."
      : null,
    ...(isUpdateCheck ? {
      archive_identifier: archive.identifier,
      archive_url: "https://archive.org/details/" + archive.identifier
    } : {})
  };
}

async function reconcileBatch(job, state, entries) {
  if (!entries.length) return;
  const ids = entries.map((level) => level.id);
  const [existingRows, archiveResults] = await Promise.all([
    existingLevelRows(ids),
    Promise.all(entries.map((level) => archiveMetadata(level.id))),
  ]);
  const existing = new Map(existingRows.map((row) => [String(row.level_id), row]));
  const insertRows = [];
  const updateRows = [];
  const updateCandidateIds = new Set();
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
      // Explicit numeric-ID submissions are update requests. Creator-profile and
      // branch scans continue to skip archived items so a profile crawl cannot
      // enqueue thousands of historical levels for re-download.
      if (level.submissionMethod === "manual-id") {
        updateCandidateIds.add(level.id);
        const row = buildLevelQueueRow(level, prior, archive, true);
        if (prior) {
          updateRows.push({ id: level.id, priorStatus: prior.status, row });
        } else {
          insertRows.push({ level_id: level.id, ...row });
        }
        continue;
      }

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
      ...buildLevelQueueRow(level, null, null, false),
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

  let available = Math.max(0, 10000 - await countPending());
  for (const item of updateRows) {
    // Updating an already-pending row consumes no additional queue slot. Moving
    // an uploaded/failed row back to pending, or inserting a purged row, does.
    const consumesSlot = item.priorStatus !== "pending";
    if (consumesSlot && available <= 0) {
      state.summary.deferred++;
      continue;
    }
    const params = query({ level_id: "eq." + item.id });
    const updated = await request("levels?" + params, {
      method: "PATCH",
      headers: { "content-type": "application/json", prefer: "return=representation" },
      body: JSON.stringify(item.row),
    });
    if (!Array.isArray(updated) || updated.length !== 1) {
      throw new Error("Could not queue the archived update check for level " + item.id + ".");
    }
    if (consumesSlot) available--;
    state.summary.updateChecksQueued++;
  }

  const batch = insertRows.slice(0, available);
  state.summary.deferred += insertRows.length - batch.length;
  if (batch.length) {
    const inserted = await request("levels?" + query({ on_conflict: "level_id" }), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        prefer: "resolution=ignore-duplicates,return=representation",
      },
      body: JSON.stringify(batch),
    });
    const insertedCount = Array.isArray(inserted) ? inserted.length : 0;
    state.summary.added += insertedCount;
    state.summary.duplicates += batch.length - insertedCount;
    state.summary.updateChecksQueued += Array.isArray(inserted)
      ? inserted.filter((row) => updateCandidateIds.has(String(row.level_id))).length
      : 0;
  }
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
  if (!/^[0-9]{1,12}$/.test(playerID)) {
    throw new Error("Could not resolve creator profile " + identifier +
      (boomlingsError ? ": " + String(boomlingsError.message || boomlingsError) : "."));
  }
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

function finishCurrentProfile(state) {
  state.currentProfile = null;
  state.inputQueue.shift();
  state.inputsProcessed++;
  state.profilesScanned++;
}

async function processJob(job) {
  const state = job.state_json && typeof job.state_json === "object"
    ? job.state_json
    : emptyState(job.requested_items || [], "");
  if (!Array.isArray(state.inputQueue)) state.inputQueue = [];
  if (!state.summary) state.summary = { added: 0, duplicates: 0, alreadyArchived: 0, updateChecksQueued: 0, deferred: 0, unverified: 0 };
  if (!Array.isArray(state.warnings)) state.warnings = [];
  state.inputsTotal = Number(state.inputsTotal || state.inputQueue.length + Number(state.inputsProcessed || 0));
  const deadline = Date.now() + CHUNK_BUDGET_MS;
  let operations = 0;

  while (Date.now() < deadline) {
    if (state.phase === "discover" && state.currentProfile &&
        Number(state.currentProfile.nextAttemptAt || 0) > Date.now()) break;
    if (state.phase === "discover" && state.inputQueue.length &&
        Number(state.inputQueue[0]?.nextAttemptAt || 0) > Date.now()) break;
    if (state.phase === "discover" && state.currentProfile) {
      const current = state.currentProfile;
      const profile = current.profile;
      try {
        const pageResult = await fetchProfileLevelPage(profile, current.page, current.searchMode || "player");
        const rawRows = pageResult.rows;
        current.searchMode = pageResult.searchMode;
        current.attempts = 0;
        current.nextAttemptAt = 0;
        const rows = rawRows.map((entry) => normalizeLevel(entry, profile, "creator-profile-likes")).filter(Boolean);
        if (!rows.length) {
          addWarning(state, "No level results were returned for " + profile.name +
            " by player ID " + profile.playerID +
            (profile.accountID ? " or creator account ID " + profile.accountID : "") + ".");
          finishCurrentProfile(state);
          await saveJob(job, state, progressFor(state, "running", "No levels returned by the available profile searches for " + profile.name + "."));
          operations++;
          continue;
        }
        const freshPage = [];
        for (const level of rows) {
          if (current.seenLevelIds[level.id]) continue;
          freshPage.push(level);
        }
        if (!freshPage.length) {
          addWarning(state, "The profile search repeated a page for " + profile.name + "; stopped to avoid cycling.");
          finishCurrentProfile(state);
        } else {
          // Commit deduplication state only after reconciliation succeeds.
          // Otherwise a transient DB/Archive failure would make the retry look
          // like a repeated page and silently discard the unprocessed levels.
          await reconcileBatch(job, state, freshPage);
          for (const level of freshPage) current.seenLevelIds[level.id] = true;
          current.pagesFetched++;
          current.page++;
          current.levelsFound += freshPage.length;
          state.levelsDiscovered += freshPage.length;
          const hasMore = pageResult.hasMore ?? (rawRows.length >= 10);
          if (!hasMore || current.levelsFound >= MAX_LEVELS_PER_PROFILE) {
            finishCurrentProfile(state);
          }
        }
        await saveJob(job, state, progressFor(state, "running",
          "Processed profile page for " + profile.name + "; " + (current.levelsFound || 0) + " level(s) found."));
        operations++;
        await pause(900);
        continue;
      } catch (error) {
        current.attempts = Number(current.attempts || 0) + 1;
        if (current.attempts >= 3) {
          current.nextAttemptAt = Date.now() + Math.min(60 * 60 * 1000,
            5 * 60 * 1000 * (2 ** Math.max(0, current.attempts - 3)));
          addWarning(state, "Profile lookup for " + profile.name + " is temporarily unavailable; the current page is preserved for retry: " + String(error?.message || error));
          await saveJob(job, state,
            progressFor(state, "queued", "Profile lookup temporarily unavailable; saved progress will retry after " + new Date(current.nextAttemptAt).toISOString() + "."),
            "queued");
          return { status: "queued", state };
        }
        await saveJob(job, state, progressFor(state, "running", "Retrying a profile lookup after an upstream error."));
        operations++;
        await pause(1000);
        continue;
      }
    }

    if (state.phase === "discover" && state.inputQueue.length) {
      const task = state.inputQueue[0];
      const item = task.item || {};
      if (item.kind === "level") {
        try {
          let data = null;
          let boomlingsError = null;
          try {
            data = await fetchBoomlingsLevelById(item.id);
          } catch (error) {
            boomlingsError = error;
          }
          if (!data) {
            try {
              data = await gdb("/level/" + encodeURIComponent(item.id));
            } catch (error) {
              throw new Error("Boomlings level lookup failed (" +
                String(boomlingsError?.message || "level not returned") +
                "); GDBrowser fallback failed (" + String(error?.message || error) + ").");
            }
          }
          const level = normalizeLevel(data, null, "manual-id");
          if (!level) throw new Error("GDBrowser did not return valid metadata for level " + item.id + ".");
          await reconcileBatch(job, state, [level]);
          state.levelsDiscovered++;
          state.inputQueue.shift();
          state.inputsProcessed++;
          await saveJob(job, state, progressFor(state, "running", "Checked level " + item.id + " against the archive."));
          operations++;
        } catch (error) {
          task.attempts = Number(task.attempts || 0) + 1;
          if (task.attempts >= 3) {
            task.nextAttemptAt = Date.now() + 5 * 60 * 1000;
            addWarning(state, "Level " + item.id + " could not be resolved yet; the input is preserved for retry: " + String(error?.message || error));
            await saveJob(job, state,
              progressFor(state, "queued", "Level lookup temporarily unavailable; this input will be retried after " + new Date(task.nextAttemptAt).toISOString() + "."),
              "queued");
            return { status: "queued", state };
          }
          await saveJob(job, state, progressFor(state, "running", "Retrying level " + item.id + " after an upstream error."));
          operations++;
          await pause(700);
        }
        continue;
      }

      try {
        const profile = await resolveProfile(item);
        state.currentProfile = {
          profile,
          page: 0,
          levelsFound: 0,
          pagesFetched: 0,
          attempts: 0,
          searchMode: "player",
          seenLevelIds: {},
        };
        await saveJob(job, state, progressFor(state, "running", "Resolved creator profile " + profile.name + "."));
        operations++;
      } catch (error) {
        task.attempts = Number(task.attempts || 0) + 1;
        if (task.attempts >= 3) {
          task.nextAttemptAt = Date.now() + 5 * 60 * 1000;
          addWarning(state, "Creator profile " + String(item.name || item.id) + " is temporarily unavailable; the input is preserved for retry: " + String(error?.message || error));
          await saveJob(job, state,
            progressFor(state, "queued", "Creator profile lookup temporarily unavailable; this input will be retried after " + new Date(task.nextAttemptAt).toISOString() + "."),
            "queued");
          return { status: "queued", state };
        }
        await saveJob(job, state, progressFor(state, "running", "Retrying a creator profile lookup."));
        operations++;
        await pause(700);
      }
      continue;
    }

    if (state.phase === "discover") {
      if (!state.levelsDiscovered) {
        await saveJob(job, state,
          progressFor(state, "failed", "No levels could be discovered or queued."),
          "failed",
          state.warnings.slice(0, 5).join(" | ") || "No levels could be discovered.");
        return { status: "failed", state };
      }
      await saveJob(job, state, progressFor(state, "completed", "Submission job completed."),
        "completed");
      return { status: "completed", state };
    }

    throw new Error("Unknown level-submission phase: " + String(state.phase));
  }

  await saveJob(job, state,
    progressFor(state, "queued", "Checkpoint saved. The next hosted worker will resume this submission."),
    "queued");
  console.log("Checkpointed level-submission job " + job.id + " after " + operations + " operations.");
  return { status: "queued", state };
}

async function runWorker(workerNumber) {
  const job = await claimJob();
  if (!job) {
    console.log("Worker " + workerNumber + ": no queued or expired level-submission jobs.");
    return;
  }
  console.log("Worker " + workerNumber + " claimed durable level-submission job " + job.id + ".");
  try {
    const result = await processJob(job);
    const state = result?.state || {};
    console.log("Level-submission job " + job.id + " saved as " + String(result?.status || "unknown") +
      "; profiles=" + Number(state.profilesScanned || 0) +
      "; levels=" + Number(state.levelsDiscovered || 0) +
      "; added=" + Number(state.summary?.added || 0) +
      "; warnings=" + (Array.isArray(state.warnings) ? state.warnings.length : 0) +
      "; warningSamples=" + JSON.stringify((Array.isArray(state.warnings) ? state.warnings : []).slice(0, 5)) + ".");
  } catch (error) {
    const state = job.state_json && typeof job.state_json === "object"
      ? job.state_json
      : emptyState(job.requested_items || [], "");
    addWarning(state, String(error?.message || error));
    await saveJob(job, state,
      progressFor(state, "queued", "Worker error; checkpoint retained for retry."),
      "queued",
      String(error?.message || error).slice(0, 400));
    console.error("Level-submission worker error; job remains resumable:", error);
  }
}

async function main() {
  const requested = Number(process.env.WORKER_COUNT || 1);
  const workerCount = Number.isFinite(requested)
    ? Math.max(1, Math.min(10, Math.floor(requested)))
    : 1;
  console.log("Starting " + workerCount + " level-submission worker(s).");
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
