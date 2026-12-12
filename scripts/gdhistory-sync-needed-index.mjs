import { readFile, writeFile } from "node:fs/promises";

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !supabaseKey) {
  throw new Error("Missing SUPABASE_URL or SUPABASE_SECRET_KEY repository secrets.");
}

const supabaseHeaders = {
  apikey: supabaseKey,
  ...(supabaseKey.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + supabaseKey }),
  accept: "application/json",
};
const gdHistoryHeaders = {
  accept: "application/json",
  "user-agent": "GD-Level-Archive-public-backup-catalogue/1.0 (+https://github.com/theogitty/gd-level-archive)",
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readPendingWithoutData() {
  const rows = [];
  const pageSize = 1000;
  for (let offset = 0; offset < 10000; offset += pageSize) {
    const url = new URL("/rest/v1/levels", supabaseUrl);
    url.search = new URLSearchParams({
      select: "level_id,title,metadata_json,level_data",
      status: "eq.pending",
      level_data: "is.null",
      order: "level_id.asc",
      limit: String(pageSize),
    }).toString();
    const response = await fetch(url, {
      headers: { ...supabaseHeaders, "range-unit": "items", range: offset + "-" + (offset + pageSize - 1) },
      signal: AbortSignal.timeout(60000),
    });
    const body = await response.text();
    if (!response.ok) {
      throw new Error("Supabase queue read failed (HTTP " + response.status + "): " + body.slice(0, 500));
    }
    const page = body ? JSON.parse(body) : [];
    if (!Array.isArray(page)) throw new Error("Supabase returned an unexpected queue response.");
    rows.push(...page);
    if (page.length < pageSize) break;
  }

  const byId = new Map();
  for (const row of rows) {
    const id = String(row.level_id ?? "").trim();
    if (!/^\d{1,12}$/.test(id)) continue;
    let metadata = row.metadata_json ?? {};
    if (typeof metadata === "string") {
      try { metadata = JSON.parse(metadata || "{}"); } catch { metadata = {}; }
    }
    byId.set(id, {
      id,
      title: String(row.title || metadata.name || metadata.title || ""),
      author: String(metadata.author || metadata.creator || "unknown"),
    });
  }
  return [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id));
}

async function searchBatch(ids) {
  const url = new URL("https://history.geometrydash.eu/api/v1/search/level/advanced/");
  url.searchParams.set("limit", String(ids.length));
  url.searchParams.set("filter", "online_id IN [" + ids.join(", ") + "] AND cache_search_available = true");
  const response = await fetch(url, {
    headers: gdHistoryHeaders,
    signal: AbortSignal.timeout(60000),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error("GDHistory search failed (HTTP " + response.status + "): " + body.slice(0, 500));
  }
  const parsed = JSON.parse(body);
  if (!Array.isArray(parsed.hits)) throw new Error("GDHistory search response did not contain a hits array.");
  return parsed.hits;
}

async function lookupDownloadRecord(item) {
  const url = "https://history.geometrydash.eu/api/v1/level/" + encodeURIComponent(item.id) + "/";
  const response = await fetch(url, {
    headers: gdHistoryHeaders,
    signal: AbortSignal.timeout(30000),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error("record lookup HTTP " + response.status + ": " + body.slice(0, 220));
  }
  const detail = JSON.parse(body);
  const records = Array.isArray(detail.records) ? detail.records : [];
  const available = records
    .filter((record) => record.level_string_available === true && record.id != null)
    .sort((a, b) => Number(b.downloads ?? 0) - Number(a.downloads ?? 0));
  if (!available.length) return null;
  const record = available[0];
  return {
    id: item.id,
    title: item.title || item.gdHistoryName || ("Level " + item.id),
    author: item.author || item.gdHistoryAuthor || "unknown",
    gdHistoryName: item.gdHistoryName || "",
    gdHistoryAuthor: item.gdHistoryAuthor || "",
    likes: item.likes ?? null,
    versions: item.versions ?? 0,
    recordId: String(record.id),
    recordDownloads: record.downloads ?? null,
    gameVersion: record.game_version ?? null,
    downloadUrl: "https://history.geometrydash.eu/level/" + item.id + "/" + record.id + "/download/gdlvl/",
  };
}

let oldIndex = {};
try {
  oldIndex = JSON.parse(await readFile("migration/gdhistory-needed-downloads.json", "utf8"));
} catch {}
const oldDownloads = Array.isArray(oldIndex.downloads) ? oldIndex.downloads : [];
const oldById = new Map(oldDownloads.map((item) => [String(item.id), item]));
const pendingRows = await readPendingWithoutData();
const pendingIds = pendingRows.map((row) => row.id);
const queueById = new Map(pendingRows.map((row) => [row.id, row]));

console.log("Live pending levels without imported playable data:", pendingIds.length);

const hits = [];
for (let offset = 0; offset < pendingIds.length; offset += 75) {
  const batch = pendingIds.slice(offset, offset + 75);
  const batchHits = await searchBatch(batch);
  hits.push(...batchHits);
  console.log("GDHistory search batch " + (Math.floor(offset / 75) + 1) + "/" +
    Math.ceil(pendingIds.length / 75) + ": " + batchHits.length + " match(es).");
  if (offset + 75 < pendingIds.length) await sleep(1000);
}

// A completely empty response while there are known links is more likely to
// be an upstream indexing/API problem than proof that every stored record vanished.
if (pendingIds.length > 0 && hits.length === 0 && oldDownloads.length > 0) {
  throw new Error("GDHistory returned zero search matches while the previous catalogue contained links. Kept the previous catalogue unchanged.");
}

const candidateById = new Map();
for (const hit of hits) {
  const id = String(hit.online_id ?? "");
  const queueItem = queueById.get(id);
  if (!queueItem || hit.is_public !== true || hit.cache_level_string_available !== true || hit.is_deleted === true) continue;
  candidateById.set(id, {
    id,
    title: queueItem.title || String(hit.cache_level_name || ""),
    author: queueItem.author || String(hit.cache_username || "unknown"),
    gdHistoryName: String(hit.cache_level_name || ""),
    gdHistoryAuthor: String(hit.cache_username || ""),
    likes: hit.cache_likes ?? null,
    versions: hit.cache_available_versions ?? 0,
  });
}
const candidates = [...candidateById.values()].sort((a, b) => Number(a.id) - Number(b.id));
const downloads = [];
const noRecord = [];
const errors = [];
let newRecordLookups = 0;

for (let index = 0; index < candidates.length; index++) {
  const item = candidates[index];
  const previous = oldById.get(item.id);
  if (previous?.downloadUrl && previous?.recordId) {
    downloads.push({
      ...previous,
      title: item.title || previous.title,
      author: item.author || previous.author,
      gdHistoryName: item.gdHistoryName || previous.gdHistoryName || "",
      gdHistoryAuthor: item.gdHistoryAuthor || previous.gdHistoryAuthor || "",
      likes: item.likes,
      versions: item.versions,
    });
    continue;
  }

  newRecordLookups++;
  try {
    const link = await lookupDownloadRecord(item);
    if (link) {
      downloads.push(link);
      console.log("New GDHistory .gdlvl link found for " + item.id + " (record " + link.recordId + ").");
    } else {
      noRecord.push(item.id);
      console.log("GDHistory reports cached data for " + item.id + " but no downloadable record was listed.");
    }
  } catch (error) {
    errors.push({ id: item.id, message: error?.message ?? String(error) });
    console.log("Record lookup failed for " + item.id + ": " + (error?.message ?? String(error)));
    // Keep an old entry when possible; only new IDs without an old link are omitted.
    if (previous?.downloadUrl) downloads.push(previous);
  }
  if (index < candidates.length - 1) await sleep(1100);
}

downloads.sort((a, b) => Number(a.id) - Number(b.id));
const linkedIds = new Set(downloads.map((item) => String(item.id)));
const unmatched = pendingRows
  .filter((row) => !candidateById.has(row.id))
  .map(({ id, title, author }) => ({ id, title, author }));
const unmatchedCount = unmatched.length;
const candidateWithoutLinkCount = candidates.filter((item) => !linkedIds.has(item.id)).length;

// Queue newly unmatched IDs through GDHistory's own public "Save level now"
// feature. This asks GDHistory's separate downloader to collect the data;
// it does not fetch files here, modify Supabase, or upload to Internet Archive.
let previousRequestReport = {};
try {
  previousRequestReport = JSON.parse(await readFile("migration/gdhistory-refresh-requests.json", "utf8"));
} catch {}
const requestResults = new Map(
  (Array.isArray(previousRequestReport.results) ? previousRequestReport.results : [])
    .map((item) => [String(item.id), item]),
);
const terminalRequestStates = new Set(["queued", "already_queued", "invalid_id"]);
const newQueueRequests = unmatched
  .filter((item) => !terminalRequestStates.has(requestResults.get(item.id)?.status))
  .slice(0, 25);
const requestDelayMs = 2500;
let newlyQueued = 0;
let alreadyQueued = 0;
let invalidQueueIds = 0;
let queueRequestErrors = 0;
let queueStopReason = null;

for (let index = 0; index < newQueueRequests.length; index++) {
  const item = newQueueRequests[index];
  const attemptedAt = new Date().toISOString();
  const previous = requestResults.get(item.id);
  let result;
  try {
    const response = await fetch(
      "https://history.geometrydash.eu/api/v1/level/" + encodeURIComponent(item.id) + "/save/?" + Date.now(),
      {
        method: "GET",
        headers: gdHistoryHeaders,
        signal: AbortSignal.timeout(20000),
      },
    );
    const body = await response.text();
    let data = null;
    try { data = JSON.parse(body); } catch {}
    if (response.ok && data?.success === true) {
      result = {
        id: item.id, title: item.title, author: item.author,
        status: "queued", httpStatus: response.status,
        requestedAt: previous?.requestedAt || attemptedAt,
        lastTriedAt: attemptedAt,
        attempts: Number(previous?.attempts || 0) + 1,
      };
      newlyQueued++;
    } else if (data?.fail_reason === 1) {
      result = {
        id: item.id, title: item.title, author: item.author,
        status: "already_queued", httpStatus: response.status,
        requestedAt: previous?.requestedAt || attemptedAt,
        lastTriedAt: attemptedAt,
        attempts: Number(previous?.attempts || 0) + 1,
      };
      alreadyQueued++;
    } else if (data?.fail_reason === 2) {
      result = {
        id: item.id, title: item.title, author: item.author,
        status: "invalid_id", httpStatus: response.status,
        requestedAt: previous?.requestedAt || attemptedAt,
        lastTriedAt: attemptedAt,
        attempts: Number(previous?.attempts || 0) + 1,
      };
      invalidQueueIds++;
    } else {
      result = {
        id: item.id, title: item.title, author: item.author,
        status: "error", httpStatus: response.status,
        message: String(data?.error || body || "Unexpected response").slice(0, 300),
        lastTriedAt: attemptedAt,
        attempts: Number(previous?.attempts || 0) + 1,
      };
      queueRequestErrors++;
      if (response.status === 429 || response.status >= 500) {
        queueStopReason = "GDHistory returned HTTP " + response.status + "; stopped queue requests for this sync.";
      }
    }
  } catch (error) {
    result = {
      id: item.id, title: item.title, author: item.author,
      status: "error",
      message: String(error?.message || error).slice(0, 300),
      lastTriedAt: attemptedAt,
      attempts: Number(previous?.attempts || 0) + 1,
    };
    queueRequestErrors++;
    queueStopReason = "A GDHistory priority-queue request failed; stopped queue requests for this sync.";
  }
  requestResults.set(item.id, result);
  console.log("GDHISTORY_QUEUE_REQUEST " + JSON.stringify(result));
  if (queueStopReason) break;
  if (index < newQueueRequests.length - 1) await sleep(requestDelayMs);
}

const allRequestResults = [...requestResults.values()]
  .sort((a, b) => Number(a.id) - Number(b.id));
const currentRequestResults = unmatched.map((item) =>
  requestResults.get(item.id) || { id: item.id, status: "not_requested" },
);
const currentQueueCounts = {
  queued: currentRequestResults.filter((item) => item.status === "queued").length,
  alreadyQueued: currentRequestResults.filter((item) => item.status === "already_queued").length,
  invalid: currentRequestResults.filter((item) => item.status === "invalid_id").length,
  errors: currentRequestResults.filter((item) => item.status === "error").length,
  notRequested: currentRequestResults.filter((item) => item.status === "not_requested").length,
};
const requestReportChanged =
  newlyQueued + alreadyQueued + invalidQueueIds + queueRequestErrors > 0 ||
  previousRequestReport.currentUnmatchedCount !== unmatchedCount ||
  JSON.stringify(previousRequestReport.results || []) !== JSON.stringify(allRequestResults);
const requestReport = {
  createdAt: previousRequestReport.createdAt || new Date().toISOString(),
  updatedAt: requestReportChanged
    ? new Date().toISOString()
    : (previousRequestReport.updatedAt || new Date().toISOString()),
  purpose: "Automatic requests to GDHistory's public priority-download queue for pending IDs without currently indexed playable backups. A queued status is not proof that a playable backup has been captured.",
  delayMs: requestDelayMs,
  maxNewRequestsPerSync: 25,
  targetCount: unmatchedCount,
  currentUnmatchedCount: unmatchedCount,
  counts: currentQueueCounts,
  remaining: currentQueueCounts.errors + currentQueueCounts.notRequested,
  stopReason: queueStopReason,
  results: allRequestResults,
};
await writeFile("migration/gdhistory-refresh-requests.json", JSON.stringify(requestReport, null, 2) + "\n");
console.log("GDHISTORY_QUEUE_SUMMARY " + JSON.stringify({
  currentUnmatched: unmatchedCount,
  newRequests: newQueueRequests.length,
  newlyQueued,
  alreadyQueued,
  invalid: invalidQueueIds,
  errors: queueRequestErrors,
  currentlyNotRequested: currentQueueCounts.notRequested,
  stopped: queueStopReason,
}));

const stable = {
  source: "Live Supabase pending queue + GDHistory public API",
  scope: "pending queue rows without imported playable data; public GDHistory records only",
  pendingWithoutDataCount: pendingRows.length,
  searchMatchCount: hits.length,
  playablePublicCandidateCount: candidates.length,
  downloadLinkCount: downloads.length,
  candidateWithoutLinkCount,
  unmatchedCount,
  unmatched,
  noRecord,
  downloads,
};
const priorStable = {
  source: oldIndex.source,
  scope: oldIndex.scope,
  pendingWithoutDataCount: oldIndex.pendingWithoutDataCount,
  searchMatchCount: oldIndex.searchMatchCount,
  playablePublicCandidateCount: oldIndex.playablePublicCandidateCount,
  downloadLinkCount: oldIndex.downloadLinkCount,
  candidateWithoutLinkCount: oldIndex.candidateWithoutLinkCount,
  unmatchedCount: oldIndex.unmatchedCount,
  unmatched: oldIndex.unmatched ?? [],
  noRecord: oldIndex.noRecord ?? [],
  downloads: oldDownloads,
};
const unchanged = JSON.stringify(stable) === JSON.stringify(priorStable);
const result = {
  generatedAt: unchanged && oldIndex.generatedAt ? oldIndex.generatedAt : new Date().toISOString(),
  ...stable,
};
await writeFile("migration/gdhistory-needed-downloads.json", JSON.stringify(result, null, 2) + "\n");

console.log("SUMMARY:", JSON.stringify({
  pendingWithoutData: result.pendingWithoutDataCount,
  gdHistoryMatches: result.playablePublicCandidateCount,
  downloadableLinks: result.downloadLinkCount,
  withoutLink: result.candidateWithoutLinkCount,
  unmatched: result.unmatchedCount,
  noRecord: noRecord.length,
  lookupErrors: errors.length,
  newRecordLookups,
  catalogueChanged: !unchanged,
}));
