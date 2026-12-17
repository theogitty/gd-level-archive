// Local, sequential Geometry Dash level acquisition worker.
// Run this only from a network that successfully passes probe-boomlings-access.mjs.
// The existing owner passphrase is requested interactively and is never logged or stored.
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { Buffer } from "node:buffer";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const BOOMLINGS_URL = "https://www.boomlings.com/database/downloadGJLevel22.php";
const CATALOGUE_URL = "https://www.boomlings.com/database/getGJLevels21.php";
const COMMON_SECRET = "Wmfd2893gb7";
const HASH_SALT = "xI25fpAapCQg";
const ARCHIVE_API = "https://ripiqfcdurmdwgawgbva.supabase.co/functions/v1/archive-api";
const REQUEST_DELAY_MS = 5_000;
const CATALOGUE_DELAY_MS = 3_000;
const DISCOVERY_INTERVAL_MS = 30 * 60 * 1_000;
const STATE_DIRECTORY = resolve(process.env.GDLA_STATE_DIR || resolve(process.cwd(), "data"));
const DISCOVERY_STATE_PATH = resolve(STATE_DIRECTORY, "gdla-discovery-state.json");
const CATALOGUE_SORTS = [
  { type: 4, name: "recent", keepScanning: true },
  { type: 2, name: "most-liked" },
  { type: 1, name: "most-downloaded" },
  { type: 3, name: "trending" },
  { type: 6, name: "featured" },
  { type: 7, name: "magic" },
  { type: 11, name: "awarded" },
  { type: 16, name: "hall-of-fame" },
  { type: 15, name: "gd-world-liked" },
  { type: 17, name: "gd-world-featured" },
  { type: 21, name: "daily-history" },
  { type: 22, name: "weekly-history" },
  { type: 23, name: "event-history" },
  { type: 28, name: "gd-lite-weekly" },
  { type: 29, name: "gd-lite-bonus" },
  { type: 31, name: "hyped" },
  { type: 32, name: "past-daily-history" },
  { type: 33, name: "past-weekly-history" },
  { type: 34, name: "past-event-history" },
];
const QUEUE_PAGE_SIZE = 50;
const DEFAULT_MAX_LEVELS = 100;
const MAX_RAW_LEVEL_BYTES = 32 * 1024 * 1024;

function parsePairs(section, separator = ":") {
  const result = {};
  let index = 0;
  let lastKey = null;
  for (const item of section.split(separator)) {
    if (index % 2 === 0) {
      const key = Number.parseInt(item, 10);
      if (Number.isFinite(key) && /^\d+$/.test(item)) {
        lastKey = key;
      } else {
        index -= 1;
        if (lastKey !== null) result[lastKey] = String(result[lastKey] ?? "") + separator + item;
      }
    } else if (lastKey !== null) {
      result[lastKey] = item;
    }
    index += 1;
  }
  return result;
}

function parseCatalogueResponse(responseText, httpStatus, sort) {
  const text = String(responseText ?? "");
  if (httpStatus === 403 && /error code:\s*1005|error\s*1005/i.test(text)) {
    return { kind: "blocked", reason: "Cloudflare ASN error 1005" };
  }
  if (httpStatus === 403) return { kind: "blocked", reason: "HTTP 403 from the catalogue endpoint" };
  if (httpStatus === 429 || /error code:\s*1015|error\s*1015/i.test(text)) {
    return { kind: "rate-limited", reason: "Catalogue rate limit response" };
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { kind: "http-error", reason: "Catalogue HTTP " + httpStatus };
  }
  if (text.trim() === "-1" || !text.trim()) return { kind: "empty", records: [], total: 0, amount: 0 };

  const sections = text.split("#");
  if (sections.length < 4) return { kind: "invalid", reason: "Catalogue response did not contain all expected sections." };
  const creators = new Map();
  for (const item of (sections[1] || "").split("|")) {
    if (!item) continue;
    const fields = item.split(":");
    if (/^\d+$/.test(fields[0] || "") && fields[1]) creators.set(String(fields[0]), fields[1]);
  }

  const difficultyNames = { 10: "Easy", 20: "Normal", 30: "Hard", 40: "Harder", 50: "Insane" };
  const demonNames = { 3: "Easy Demon", 4: "Medium Demon", 0: "Hard Demon", 5: "Insane Demon", 6: "Extreme Demon" };
  const lengthNames = { 0: "Tiny", 1: "Short", 2: "Medium", 3: "Long", 4: "XL", 5: "Platformer" };
  const records = [];
  for (const item of (sections[0] || "").split("|")) {
    if (!item) continue;
    const fields = parsePairs(item);
    const id = String(fields[1] ?? "");
    if (!/^\d{1,12}$/.test(id)) continue;
    const playerId = String(fields[6] ?? "");
    const isDemon = String(fields[17] ?? "0") === "1";
    const demonDifficulty = Number(fields[43] ?? 0);
    const normalDifficulty = Number(fields[9] ?? 0);
    let description = "";
    try {
      const encoded = String(fields[3] ?? "");
      description = encoded ? Buffer.from(encoded, "base64url").toString("utf8").slice(0, 4000) : "";
    } catch {}
    records.push({
      id,
      name: String(fields[2] ?? "").slice(0, 500),
      description,
      author: creators.get(playerId) || "",
      playerID: playerId,
      difficulty: isDemon ? (demonNames[demonDifficulty] || "Demon") : (difficultyNames[normalDifficulty] || "Unrated"),
      length: lengthNames[Number(fields[15])] || "Unknown",
      stars: Number(fields[18] ?? 0) || 0,
      likes: Number(fields[14] ?? 0) || 0,
      downloads: Number(fields[10] ?? 0) || 0,
      version: Number(fields[5] ?? 0) || 0,
      officialSong: Number(fields[35] ?? 0) || 0,
      demon: isDemon,
      demonDifficulty,
      epicValue: Number(fields[42] ?? 0) || 0,
      objects: Number(fields[45] ?? 0) || 0,
      catalogSort: sort.type,
      catalogSortName: sort.name,
      serverFields: fields,
    });
  }

  const pageInfo = (sections[3] || "").split(":").map((value) => Number.parseInt(value, 10));
  if (pageInfo.length < 3 || pageInfo.some((value) => !Number.isFinite(value) || value < 0)) {
    return { kind: "invalid", reason: "Catalogue page information was missing or malformed." };
  }
  return {
    kind: "ok",
    records,
    total: pageInfo[0],
    offset: pageInfo[1],
    amount: pageInfo[2],
  };
}

async function fetchCataloguePage(sort, page) {
  const body = new URLSearchParams({
    secret: COMMON_SECRET,
    gameVersion: "22",
    binaryVersion: "51",
    gdw: "0",
    type: String(sort.type),
    diff: "-",
    len: "-",
    page: String(page),
    total: "0",
    str: "",
  });
  if (sort.type === 31) body.set("hypeSecret", "1");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(CATALOGUE_URL, {
        method: "POST",
        headers: { "User-Agent": "", "Content-Type": "application/x-www-form-urlencoded" },
        body,
        redirect: "follow",
        signal: AbortSignal.timeout(30_000),
      });
      if ((response.status === 408 || response.status === 425 || response.status >= 500) && attempt < 2) {
        const backoff = 5_000 * (attempt + 1);
        console.warn("Catalogue endpoint temporary HTTP " + response.status + "; retrying in " + backoff + " ms.");
        await new Promise((resolve) => setTimeout(resolve, backoff));
        continue;
      }
      return parseCatalogueResponse(await response.text(), response.status, sort);
    } catch (error) {
      if (attempt === 2) throw error;
      const backoff = 5_000 * (attempt + 1);
      console.warn("Catalogue network error; retrying in " + backoff + " ms: " + String(error).slice(0, 180));
      await new Promise((resolve) => setTimeout(resolve, backoff));
    }
  }
  return { kind: "http-error", reason: "Catalogue request failed after retries." };
}

async function readDiscoveryState() {
  try {
    const state = JSON.parse(await readFile(DISCOVERY_STATE_PATH, "utf8"));
    if (state?.version === 1 && state.sorts && typeof state.sorts === "object") return state;
  } catch {}
  return { version: 1, lastRunAt: null, sorts: {} };
}

async function writeDiscoveryState(state) {
  await mkdir(STATE_DIRECTORY, { recursive: true });
  await writeFile(DISCOVERY_STATE_PATH, JSON.stringify(state, null, 2) + "\n", "utf8");
}

function nextCataloguePage(sort, progress, result, currentPage) {
  if (result.kind === "empty" || result.total <= 0 || result.amount <= 0) {
    return sort.keepScanning ? 1 : 0;
  }
  const totalPages = Math.ceil(result.total / result.amount);
  const next = currentPage + 1;
  if (next >= totalPages) return sort.keepScanning ? 1 : 0;
  return next;
}

async function sendDiscoveredRecords(token, records) {
  if (!records.length) return { saved: 0, duplicates: 0, deferred: 0 };
  return await apiRequest("/levels/acquisition-discover", token, {
    method: "POST",
    body: JSON.stringify({ levels: records }),
    signal: AbortSignal.timeout(60_000),
  });
}

async function runCatalogueDiscovery(token, pagesPerSort) {
  const state = await readDiscoveryState();
  let pageRequests = 0;
  let discovered = 0;
  let inserted = 0;
  let duplicates = 0;
  let deferred = 0;

  console.log("Starting public catalogue discovery across " + CATALOGUE_SORTS.length + " catalogue categories.");
  console.log("Catalogue requests are spaced at least " + CATALOGUE_DELAY_MS + " ms apart.");
  const work = [];

  // Always re-check the newest recent page so newly published levels enter the queue.
  const recent = CATALOGUE_SORTS.find((item) => item.type === 4);
  work.push({ sort: recent, page: 0, head: true });

  for (const sort of CATALOGUE_SORTS) {
    const progress = state.sorts[String(sort.type)] || {};
    if (progress.complete && !sort.keepScanning) continue;
    let page = Number.isSafeInteger(progress.nextPage) ? progress.nextPage : (sort.keepScanning ? 1 : 0);
    if (sort.keepScanning && page === 0) page = 1;
    for (let i = 0; i < pagesPerSort; i++) {
      work.push({ sort, page: page + i, head: false });
    }
  }

  const seenPage = new Set();
  let capacityDeferred = false;
  for (const item of work) {
    if (capacityDeferred) break;
    const key = item.sort.type + ":" + item.page;
    if (seenPage.has(key)) continue;
    seenPage.add(key);
    const result = await fetchCataloguePage(item.sort, item.page);
    pageRequests++;
    if (result.kind === "blocked" || result.kind === "rate-limited" || result.kind === "http-error" || result.kind === "invalid") {
      console.error("Catalogue discovery stopped: " + result.reason + ". No network retry or route change was attempted.");
      state.lastRunAt = new Date().toISOString();
      await writeDiscoveryState(state);
      return { ok: false, disabled: true, reason: result.reason, pageRequests, discovered, inserted };
    }

    if (result.kind === "empty") {
      if (!item.head) {
        const progress = state.sorts[String(item.sort.type)] || {};
        state.sorts[String(item.sort.type)] = {
          nextPage: nextCataloguePage(item.sort, progress, result, item.page),
          complete: !item.sort.keepScanning,
          lastPageAt: new Date().toISOString(),
        };
      }
    } else if (result.records.length) {
      const response = await sendDiscoveredRecords(token, result.records);
      discovered += result.records.length;
      inserted += Number(response.saved || 0);
      duplicates += Number(response.duplicates || 0);
      deferred += Number(response.deferred || 0);
      if (!item.head) {
        const progress = state.sorts[String(item.sort.type)] || {};
        const hasDeferred = Number(response.deferred || 0) > 0;
        state.sorts[String(item.sort.type)] = {
          nextPage: hasDeferred ? item.page : nextCataloguePage(item.sort, progress, result, item.page),
          total: result.total,
          complete: !hasDeferred && !item.sort.keepScanning && item.page + 1 >= Math.ceil(result.total / Math.max(1, result.amount)),
          lastPageAt: new Date().toISOString(),
        };
        if (hasDeferred) {
          capacityDeferred = true;
          console.log("Queue capacity reached; this catalogue page cursor was retained for the next session.");
        }
      } else {
        const progress = state.sorts[String(item.sort.type)] || {};
        state.sorts[String(item.sort.type)] = {
          ...progress,
          nextPage: Math.max(1, Number(progress.nextPage) || 1),
          total: result.total,
          lastHeadAt: new Date().toISOString(),
        };
      }
    } else if (!item.head) {
      const progress = state.sorts[String(item.sort.type)] || {};
      state.sorts[String(item.sort.type)] = {
        nextPage: nextCataloguePage(item.sort, progress, result, item.page),
        total: result.total,
        complete: !item.sort.keepScanning && item.page + 1 >= Math.ceil(result.total / Math.max(1, result.amount)),
        lastPageAt: new Date().toISOString(),
      };
    }

    state.lastRunAt = new Date().toISOString();
    await writeDiscoveryState(state);
    console.log("CATALOGUE " + item.sort.name + " page " + item.page +
      ": " + result.records.length + " records; queue added " + (item.head ? "via recent-head scan" : "via paginated scan") + ".");
    await new Promise((resolve) => setTimeout(resolve, CATALOGUE_DELAY_MS));
  }

  state.lastRunAt = new Date().toISOString();
  await writeDiscoveryState(state);
  const summary = { pageRequests, discovered, inserted, duplicates, deferred };
  console.log("CATALOGUE DISCOVERY SUMMARY " + JSON.stringify(summary));
  return { ok: true, disabled: false, ...summary };
}

function parseCatalogPages(argv) {
  const index = argv.indexOf("--catalog-pages");
  if (index === -1) return 3;
  const value = Number(argv[index + 1]);
  if (!Number.isSafeInteger(value) || value < 1 || value > 10) {
    throw new Error("--catalog-pages must be an integer from 1 to 10.");
  }
  return value;
}

function hash1ForEncodedLevel(encodedLevelString) {
  let material;
  if (encodedLevelString.length < 41) {
    material = encodedLevelString + HASH_SALT;
  } else {
    const sample = Array(40).fill("?");
    const stride = Math.floor(encodedLevelString.length / 40);
    for (let i = 0; i < 40; i += 1) sample[i] = encodedLevelString[i * stride];
    material = sample.join("") + HASH_SALT;
  }
  return createHash("sha1").update(material, "utf8").digest("hex");
}

function parseBoomlingsResponse(responseText, httpStatus, requestedId) {
  const text = String(responseText ?? "");
  if (httpStatus === 403 && /error code:\s*1005|error\s*1005/i.test(text)) {
    return { kind: "blocked", reason: "Cloudflare ASN error 1005" };
  }
  if (httpStatus === 403) return { kind: "blocked", reason: "HTTP 403 from Boomlings" };
  if (httpStatus === 429 || /error code:\s*1015|error\s*1015/i.test(text)) {
    return { kind: "rate-limited", reason: "Boomlings rate limit response" };
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { kind: "http-error", reason: "Boomlings HTTP " + httpStatus };
  }
  if (/^\s*-1(?:\s|$)/.test(text)) return { kind: "unavailable", reason: "Boomlings returned -1" };

  const segments = text.split("#");
  const level = parsePairs(segments[0] ?? "");
  const reportedId = level[1] == null ? "" : String(level[1]);
  const encodedLevelString = typeof level[4] === "string" ? level[4] : "";
  const hash1 = String(segments[1] ?? "").toLowerCase();

  if (!/^1:/.test(segments[0] ?? "") || reportedId !== requestedId) {
    return { kind: "invalid", reason: "Response did not contain the requested level ID" };
  }
  if (encodedLevelString.length < 10 || encodedLevelString.length > 16_000_000) {
    return { kind: "invalid", reason: "Response contained a missing or oversized playable level string" };
  }
  if (!/^[a-f0-9]{40}$/.test(hash1) || hash1ForEncodedLevel(encodedLevelString) !== hash1) {
    return { kind: "invalid", reason: "Boomlings level hash1 verification failed" };
  }

  let raw;
  try {
    raw = gunzipSync(Buffer.from(encodedLevelString, "base64url"), {
      maxOutputLength: MAX_RAW_LEVEL_BYTES,
    }).toString("utf8");
  } catch (error) {
    return { kind: "invalid", reason: "Playable level gzip decoding failed: " + String(error).slice(0, 160) };
  }
  if (Buffer.byteLength(raw, "utf8") < 20 || !raw.includes(",") || !raw.includes(";")) {
    return { kind: "invalid", reason: "Decoded playable data failed structural validation" };
  }

  return {
    kind: "playable",
    reportedId,
    encodedLevelString,
    hash1,
    decodedBytes: Buffer.byteLength(raw, "utf8"),
  };
}

function parseMax(argv) {
  const index = argv.indexOf("--max");
  if (index === -1) return DEFAULT_MAX_LEVELS;
  const value = Number(argv[index + 1]);
  if (!Number.isSafeInteger(value) || value < 1 || value > 1000) {
    throw new Error("--max must be an integer from 1 to 1000.");
  }
  return value;
}

async function apiRequest(path, token, options = {}) {
  const { timeoutMs = 45_000, ...fetchOptions } = options;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(ARCHIVE_API + path, {
        ...fetchOptions,
        headers: {
          "x-archive-admin-token": token,
          accept: "application/json",
          ...(options.body ? { "content-type": "application/json" } : {}),
          ...(options.headers || {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      const retryableStatus = response.status === 408 || response.status === 425 ||
        response.status === 429 || response.status >= 500;
      if (retryableStatus && attempt < 2) {
        const retryAfter = Number(response.headers.get("retry-after") || 0) * 1000;
        const backoff = Math.min(Math.max(retryAfter, 1_500 * (2 ** attempt)), 12_000);
        console.warn("Archive API temporary HTTP " + response.status + "; retrying in " + backoff + " ms.");
        await new Promise((resolve) => setTimeout(resolve, backoff));
        continue;
      }
      let payload = {};
      try { payload = text ? JSON.parse(text) : {}; } catch { payload = { message: text.slice(0, 300) }; }
      if (!response.ok) {
        const error = new Error("Archive API HTTP " + response.status + ": " + String(payload.error || payload.message || "request failed"));
        error.status = response.status;
        throw error;
      }
      return payload;
    } catch (error) {
      lastError = error;
      const isPermanentHttpError = Number.isInteger(error?.status) &&
        error.status < 500 && ![408, 425, 429].includes(error.status);
      if (isPermanentHttpError || attempt === 2) throw error;
      const backoff = 1_500 * (2 ** attempt);
      console.warn("Archive API connection error; retrying in " + backoff + " ms: " + String(error).slice(0, 180));
      await new Promise((resolve) => setTimeout(resolve, backoff));
    }
  }
  throw lastError || new Error("Archive API request failed after retries.");
}

async function getQueue(token, excludedIds = new Set()) {
  const params = new URLSearchParams({ limit: String(QUEUE_PAGE_SIZE) });
  if (excludedIds.size) params.set("exclude", [...excludedIds].join(","));
  return await apiRequest("/levels/acquisition-queue?" + params.toString(), token);
}

async function markUnavailable(token, id, detail) {
  return await apiRequest("/levels/acquisition-result", token, {
    method: "POST",
    body: JSON.stringify({ id, result: "unavailable", detail }),
  });
}

async function savePlayableLevel(token, item, parsed) {
  return await apiRequest("/levels/acquisition-import", token, {
    method: "POST",
    body: JSON.stringify({
      id: String(item.level_id),
      reportedLevelId: parsed.reportedId,
      encodedLevelString: parsed.encodedLevelString,
      hash1: parsed.hash1,
      source: "official-boomlings-downloadGJLevel22",
    }),
    timeoutMs: 90_000,
  });
}

async function downloadLevel(id) {
  const body = new URLSearchParams({
    levelID: id,
    secret: COMMON_SECRET,
    binaryVersion: "51",
  });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(BOOMLINGS_URL, {
        method: "POST",
        headers: { "User-Agent": "", "Content-Type": "application/x-www-form-urlencoded" },
        body,
        redirect: "follow",
        signal: AbortSignal.timeout(30_000),
      });
      if ((response.status === 408 || response.status === 425 || response.status >= 500) && attempt < 2) {
        const backoff = 10_000 * (attempt + 1);
        console.warn("Boomlings temporary HTTP " + response.status + "; retrying in " + backoff + " ms.");
        await new Promise((resolve) => setTimeout(resolve, backoff));
        continue;
      }
      return { status: response.status, text: await response.text() };
    } catch (error) {
      if (attempt === 2) throw error;
      const backoff = 10_000 * (attempt + 1);
      console.warn("Boomlings network error; retrying in " + backoff + " ms: " + String(error).slice(0, 180));
      await new Promise((resolve) => setTimeout(resolve, backoff));
    }
  }
  throw new Error("Boomlings download request failed after retries.");
}

function selfTest() {
  const id = "128";
  const raw = "1,1,2,2;3,3,4,4;5,5,6,6;7,7,8,8;";
  const encoded = gzipSync(Buffer.from(raw, "utf8")).toString("base64url");
  const hash1 = hash1ForEncodedLevel(encoded);
  const synthetic = "1:" + id + ":2:Test:3::4:" + encoded + ":5:1:6:12345#"+hash1+"#"+"a".repeat(40)+"####";
  const result = parseBoomlingsResponse(synthetic, 200, id);
  if (result.kind !== "playable" || result.decodedBytes !== Buffer.byteLength(raw)) {
    throw new Error("Self-test failed: " + JSON.stringify(result));
  }
  if (parseBoomlingsResponse("error code: 1005", 403, id).kind !== "blocked") {
    throw new Error("Self-test failed: Cloudflare 1005 classification.");
  }
  if (parseBoomlingsResponse("-1", 200, id).kind !== "unavailable") {
    throw new Error("Self-test failed: unavailable-level classification.");
  }
  const searchFixture = [
    "1:128:2:Example:3:VGVzdCBkZXNjcmlwdGlvbg==:5:22:6:123:9:30:10:999:14:55:15:3:17:0:18:7:35:1:42:0:43:0:45:500",
    "123:Creator:456",
    "",
    "1:0:1",
    "hash"
  ].join("#");
  const catalogue = parseCatalogueResponse(searchFixture, 200, { type: 4, name: "recent" });
  if (catalogue.kind !== "ok" || catalogue.records.length !== 1 ||
      catalogue.records[0].id !== "128" || catalogue.records[0].author !== "Creator" ||
      catalogue.records[0].difficulty !== "Hard" || catalogue.total !== 1) {
    throw new Error("Self-test failed: catalogue parsing: " + JSON.stringify(catalogue));
  }
  console.log("SELF-TEST PASSED: response parsing, gzip decode, ID matching, hash1 validation and stop conditions.");
}

function parsePollMinutes(argv) {
  const index = argv.indexOf("--poll-minutes");
  if (index === -1) return 15;
  const value = Number(argv[index + 1]);
  if (!Number.isSafeInteger(value) || value < 1 || value > 360) {
    throw new Error("--poll-minutes must be an integer from 1 to 360.");
  }
  return value;
}

async function processBatch(token, maxLevels, initialQueue, excludedIds) {
  let acquired = 0;
  let unavailable = 0;
  let errors = 0;
  let requests = 0;
  let stopReason = null;

  while (requests < maxLevels) {
    const queue = requests === 0 ? initialQueue : await getQueue(token, excludedIds);
    const item = queue.items?.[0];
    if (!item) break;
    const id = String(item.level_id);
    if (!/^\d{1,12}$/.test(id)) {
      errors++;
      stopReason = "Archive API returned an invalid level ID.";
      break;
    }

    let result;
    try {
      const response = await downloadLevel(id);
      result = parseBoomlingsResponse(response.text, response.status, id);
    } catch (error) {
      errors++;
      stopReason = "Network/runtime error: " + String(error).slice(0, 220);
      break;
    }
    requests++;

    if (result.kind === "blocked" || result.kind === "rate-limited" || result.kind === "http-error" || result.kind === "invalid") {
      errors++;
      stopReason = result.reason + ". The worker stopped without retrying or changing networks.";
      break;
    }
    if (result.kind === "unavailable") {
      const marked = await markUnavailable(token, id, result.reason);
      excludedIds.add(id);
      // A server-side write should normally persist a six-hour cooldown. Keep
      // an in-memory exclusion as well so a failed/no-op update cannot trap
      // this process in an endless loop on the first queue row.
      while (excludedIds.size > 100) {
        const oldest = excludedIds.values().next().value;
        excludedIds.delete(oldest);
      }
      unavailable++;
      if (marked.updated) {
        console.log("UNAVAILABLE " + id + ": " + result.reason + " (database cooldown set; skipped)");
      } else {
        console.log("UNAVAILABLE " + id + ": " + result.reason + " (cooldown write was not confirmed; skipped for this session)");
      }
    } else if (result.kind === "playable") {
      try {
        await savePlayableLevel(token, item, result);
        acquired++;
        console.log("IMPORTED " + id + " " + String(item.title || "") + " (" + result.decodedBytes + " playable bytes)");
      } catch (error) {
        if (error?.status === 409) {
          console.log("SKIP " + id + ": the queue row already has playable data or is no longer pending.");
        } else {
          errors++;
          stopReason = "Archive API import failed for " + id + ": " + String(error).slice(0, 220);
          break;
        }
      }
    }

    if (requests < maxLevels) await new Promise((resolve) => setTimeout(resolve, REQUEST_DELAY_MS));
  }

  const summary = { requests, acquired, unavailable, errors, stopReason };
  console.log("SUMMARY " + JSON.stringify({
    ...summary,
    note: "Imported level data remains pending until the existing hourly Internet Archive uploader verifies and archives it.",
  }));
  return summary;
}

export async function runAcquisitionBatch(options = {}) {
  const token = String(process.env.GDLA_ADMIN_TOKEN || "").trim();
  if (!token) throw new Error("GDLA_ADMIN_TOKEN is not configured in the Railway service.");

  const maxLevels = Number(options.maxLevels ?? process.env.MAX_LEVELS_PER_RUN ?? 5);
  if (!Number.isSafeInteger(maxLevels) || maxLevels < 1 || maxLevels > 10) {
    throw new Error("maxLevels must be an integer from 1 to 10.");
  }
  const discover = options.discover !== false;
  const pagesPerSort = Number(process.env.CATALOG_PAGES_PER_SORT || 1);
  if (!Number.isSafeInteger(pagesPerSort) || pagesPerSort < 1 || pagesPerSort > 2) {
    throw new Error("CATALOG_PAGES_PER_SORT must be 1 or 2.");
  }

  const startedAt = new Date().toISOString();
  let discovery = { skipped: true, reason: "disabled for this run" };
  if (discover) {
    const state = await readDiscoveryState();
    const lastRun = Date.parse(state.lastRunAt || "");
    if (!Number.isFinite(lastRun) || Date.now() - lastRun >= DISCOVERY_INTERVAL_MS) {
      discovery = await runCatalogueDiscovery(token, pagesPerSort);
      if (discovery.disabled) {
        console.error("Catalogue discovery paused for this cycle: " + String(discovery.reason || "upstream response was not usable"));
      }
    } else {
      discovery = {
        skipped: true,
        reason: "catalogue discovery ran within the last 30 minutes",
        nextEligibleAt: new Date(lastRun + DISCOVERY_INTERVAL_MS).toISOString()
      };
    }
  }

  const excludedUnavailableIds = new Set();
  const initial = await getQueue(token, excludedUnavailableIds);
  if (!Array.isArray(initial.items)) throw new Error("Archive API did not return an acquisition queue.");

  if (!initial.items.length) {
    const summary = {
      startedAt,
      completedAt: new Date().toISOString(),
      eligibleCount: Number(initial.eligibleCount || 0),
      queueEmpty: true,
      discovery,
      acquisition: { requests: 0, acquired: 0, unavailable: 0, errors: 0, stopReason: null }
    };
    console.log("GDLA_ACQUISITION_RESULT " + JSON.stringify(summary));
    return summary;
  }

  console.log("Eligible missing-data levels: " + String(initial.eligibleCount ?? initial.items.length));
  console.log("Maximum this invocation: " + maxLevels);
  console.log("Boomlings playable downloads remain sequential and at least five seconds apart.");
  const acquisition = await processBatch(token, maxLevels, initial, excludedUnavailableIds);
  const summary = {
    startedAt,
    completedAt: new Date().toISOString(),
    eligibleCount: Number(initial.eligibleCount || 0),
    queueEmpty: false,
    discovery,
    acquisition
  };
  console.log("GDLA_ACQUISITION_RESULT " + JSON.stringify(summary));
  return summary;
}

if (process.argv[1]?.endsWith("worker.mjs") && process.argv.includes("--self-test")) {
  selfTest();
}
