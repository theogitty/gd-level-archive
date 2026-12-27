// Railway adaptation of GDLA's sequential official Boomlings acquisition worker.
// The existing owner secret is supplied only through GDLA_ADMIN_TOKEN and is never logged.
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { Buffer } from "node:buffer";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const BOOMLINGS_URL = "https://www.boomlings.com/database/downloadGJLevel22.php";
const CATALOGUE_URL = "https://www.boomlings.com/database/getGJLevels21.php";
const LISTS_URL = "https://www.boomlings.com/database/getGJLevelLists.php";
const MAP_PACKS_URL = "https://www.boomlings.com/database/getGJMapPacks21.php";
const GAUNTLETS_URL = "https://www.boomlings.com/database/getGJGauntlets21.php";
const CONTENT_STATUS_URL = "https://www.boomlings.com/database/getGJContentStatus.php";
const COMMON_SECRET = ["Wmfd", "2893gb7"].join("");
const HASH_SALT = "xI25fpAapCQg";
const LEVEL_ID_LOOKUP_TYPE = 19; // Verified by live Recent-catalogue control probes.
const ARCHIVE_API = "https://ripiqfcdurmdwgawgbva.supabase.co/functions/v1/archive-api";
const REQUEST_DELAY_MS = 5_000;
const CATALOGUE_DELAY_MS = 3_000;
// A dedicated GitHub schedule runs catalogue discovery every two hours.
const DISCOVERY_INTERVAL_MS = 90 * 60 * 1_000;
const GAUNTLET_REFRESH_MS = 24 * 60 * 60 * 1_000;
const MAX_LIST_PAGES_PER_CYCLE = 20;
const STATE_DIRECTORY = resolve(process.env.GDLA_STATE_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || resolve(process.cwd(), "data"));
const DISCOVERY_STATE_PATH = resolve(STATE_DIRECTORY, "gdla-discovery-state.json");
const CATALOGUE_SORTS = [
  { type: 4, name: "recent", keepScanning: true },
  { type: 2, name: "most-liked" },
  { type: 1, name: "most-downloaded" },
  { type: 3, name: "trending" },
  { type: 6, name: "featured", keepScanning: true },
  { type: 7, name: "magic" },
  { type: 11, name: "awarded" },
  { type: 16, name: "hall-of-fame" },
  { type: 15, name: "gd-world-liked" },
  { type: 17, name: "gd-world-featured" },
  { type: 21, name: "daily-current-and-history", keepScanning: true },
  { type: 22, name: "weekly-current-and-history", keepScanning: true },
  { type: 23, name: "event-current-and-history", keepScanning: true },
  { type: 28, name: "gd-lite-weekly", keepScanning: true },
  { type: 29, name: "gd-lite-bonus", keepScanning: true },
  { type: 31, name: "hyped" },
  { type: 32, name: "past-daily-history" },
  { type: 33, name: "past-weekly-history" },
  { type: 34, name: "past-event-history" },

  // Additional public search filters broaden coverage beyond the ranked tabs.
  { type: 4, name: "recent-rated", stateKey: "filter:recent-rated", star: 1 },
  { type: 4, name: "recent-unrated", stateKey: "filter:recent-unrated", noStar: 1 },
  { type: 4, name: "recent-demons", stateKey: "filter:recent-demons", diff: "-2" },
  { type: 4, name: "recent-auto", stateKey: "filter:recent-auto", diff: "-3" },
  { type: 4, name: "recent-easy", stateKey: "filter:recent-easy", diff: "1" },
  { type: 4, name: "recent-normal", stateKey: "filter:recent-normal", diff: "2" },
  { type: 4, name: "recent-hard", stateKey: "filter:recent-hard", diff: "3" },
  { type: 4, name: "recent-harder", stateKey: "filter:recent-harder", diff: "4" },
  { type: 4, name: "recent-insane", stateKey: "filter:recent-insane", diff: "5" },
  { type: 4, name: "recent-easy-demons", stateKey: "filter:recent-easy-demons", diff: "-2", demonFilter: "1" },
  { type: 4, name: "recent-medium-demons", stateKey: "filter:recent-medium-demons", diff: "-2", demonFilter: "2" },
  { type: 4, name: "recent-hard-demons", stateKey: "filter:recent-hard-demons", diff: "-2", demonFilter: "3" },
  { type: 4, name: "recent-insane-demons", stateKey: "filter:recent-insane-demons", diff: "-2", demonFilter: "4" },
  { type: 4, name: "recent-extreme-demons", stateKey: "filter:recent-extreme-demons", diff: "-2", demonFilter: "5" },
  { type: 4, name: "recent-tiny", stateKey: "filter:recent-tiny", len: "0" },
  { type: 4, name: "recent-short", stateKey: "filter:recent-short", len: "1" },
  { type: 4, name: "recent-medium-length", stateKey: "filter:recent-medium-length", len: "2" },
  { type: 4, name: "recent-long", stateKey: "filter:recent-long", len: "3" },
  { type: 4, name: "recent-xl", stateKey: "filter:recent-xl", len: "4" },
  { type: 4, name: "recent-platformer", stateKey: "filter:recent-platformer", len: "5" },
  { type: 4, name: "recent-two-player", stateKey: "filter:recent-two-player", twoPlayer: 1 },
  { type: 4, name: "recent-coin-levels", stateKey: "filter:recent-coin-levels", coins: 1 },
  { type: 4, name: "recent-original-levels", stateKey: "filter:recent-original-levels", original: 1 },
  { type: 4, name: "recent-epic", stateKey: "filter:recent-epic", epic: 1 },
  // The documented parameter names are swapped: mythic=1 filters Legendary,
  // while legendary=1 filters Mythic.
  { type: 4, name: "recent-legendary", stateKey: "filter:recent-legendary", mythic: 1 },
  { type: 4, name: "recent-mythic", stateKey: "filter:recent-mythic", legendary: 1 },
];
const LIST_DIRECTORY_SORTS = [
  { type: 4, name: "lists-recent", stateKey: "lists:4" },
  { type: 1, name: "lists-most-downloaded", stateKey: "lists:1" },
  { type: 2, name: "lists-most-liked", stateKey: "lists:2" },
  { type: 3, name: "lists-trending", stateKey: "lists:3" },
  { type: 11, name: "lists-awarded", stateKey: "lists:11" },
];
const QUEUE_PAGE_SIZE = 50;
const MAX_TARGETED_RETRY_IDS = 50;
const MAX_TARGETED_LEVELS_PER_RUN = 50;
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

function catalogueStateKey(sort) {
  // Preserve v1 numeric cursors for original sorts; filtered type=4 searches
  // receive independent cursors instead of colliding with the recent feed.
  return String(sort.stateKey ?? sort.type);
}
function parsePageInfo(section) {
  const values = String(section || "").split(":").map((value) => Number.parseInt(value, 10));
  if (values.length < 3 || values.some((value) => !Number.isFinite(value) || value < 0)) return null;
  return { total: values[0], offset: values[1], amount: values[2] };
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
      officialSong: Number(fields[12] ?? 0) || 0,
      customSong: String(Number(fields[35] ?? 0) || 0),
      demon: isDemon,
      demonDifficulty,
      epicValue: Number(fields[42] ?? 0) || 0,
      objects: Number(fields[45] ?? 0) || 0,
      catalogSort: sort.type,
      catalogSortName: sort.name,
      catalogSource: sort.catalogSource || "boomlings-getGJLevels21.php",
      serverFields: fields,
    });
  }

  const pageInfo = parsePageInfo(sections[3]);
  if (!pageInfo) return { kind: "invalid", reason: "Catalogue page information was missing or malformed." };
  return { kind: "ok", records, ...pageInfo };
}

async function fetchCataloguePage(sort, page) {
  const body = new URLSearchParams({
    secret: COMMON_SECRET,
    gameVersion: "22",
    binaryVersion: "51",
    gdw: "0",
    type: String(sort.type),
    diff: sort.diff === undefined ? "-" : String(sort.diff),
    len: sort.len === undefined ? "-" : String(sort.len),
    page: String(page),
    total: "0",
    str: String(sort.str ?? ""),
  });
  for (const key of ["star", "noStar", "featured", "original", "twoPlayer", "coins", "epic", "legendary", "mythic", "demonFilter", "song", "customSong"]) {
    if (sort[key] !== undefined && sort[key] !== null) body.set(key, String(sort[key]));
  }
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
      const responseText = await response.text();
      if ((response.status === 408 || response.status === 425 || response.status >= 500) && attempt < 2) {
        const backoff = 5_000 * (attempt + 1);
        console.warn("Catalogue endpoint temporary HTTP " + response.status + "; retrying in " + backoff + " ms.");
        await new Promise((resolve) => setTimeout(resolve, backoff));
        continue;
      }
      return parseCatalogueResponse(responseText, response.status, sort);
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
    if (state?.version === 2 && state.sorts && typeof state.sorts === "object") return {
      ...state,
      mapPacks: state.mapPacks || { nextPage: 0 },
      gauntlets: state.gauntlets || {},
      listDirectories: state.listDirectories || {},
      listPages: state.listPages || {},
      listDirectoryRotation: Number(state.listDirectoryRotation || 0),
    };
    if (state?.version === 1 && state.sorts && typeof state.sorts === "object") {
      return {
        version: 2,
        lastRunAt: state.lastRunAt || null,
        sorts: state.sorts,
        mapPacks: { nextPage: 0 },
        gauntlets: {},
        listDirectories: {},
        listPages: {},
        listDirectoryRotation: 0,
      };
    }
  } catch {}
  return {
    version: 2,
    lastRunAt: null,
    sorts: {},
    mapPacks: { nextPage: 0 },
    gauntlets: {},
    listDirectories: {},
    listPages: {},
    listDirectoryRotation: 0,
  };
}

async function writeDiscoveryState(state) {
  await mkdir(STATE_DIRECTORY, { recursive: true });
  const temporaryPath = DISCOVERY_STATE_PATH + ".tmp-" + process.pid;
  await writeFile(temporaryPath, JSON.stringify(state, null, 2) + "\n", "utf8");
  await rename(temporaryPath, DISCOVERY_STATE_PATH);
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
    timeoutMs: 60_000,
  });
}

async function postBoomlings(endpoint, body, label) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "User-Agent": "", "Content-Type": "application/x-www-form-urlencoded" },
        body,
        redirect: "follow",
        signal: AbortSignal.timeout(30_000),
      });
      const responseText = await response.text();
      if ((response.status === 408 || response.status === 425 || response.status >= 500) && attempt < 2) {
        const backoff = 5_000 * (attempt + 1);
        console.warn(label + " temporary HTTP " + response.status + "; retrying in " + backoff + " ms.");
        await new Promise((resolve) => setTimeout(resolve, backoff));
        continue;
      }
      if (response.status === 403 && /error code:\s*1005|error\s*1005/i.test(responseText)) {
        return { kind: "blocked", reason: label + " Cloudflare ASN error 1005" };
      }
      if (response.status === 403) return { kind: "blocked", reason: label + " HTTP 403" };
      if (response.status === 429 || /error code:\s*1015|error\s*1015/i.test(responseText)) {
        return { kind: "rate-limited", reason: label + " rate limit response" };
      }
      if (response.status < 200 || response.status >= 300) {
        return { kind: "http-error", reason: label + " HTTP " + response.status };
      }
      if (!responseText.trim() || responseText.trim() === "-1") return { kind: "empty", text: responseText };
      return { kind: "ok", text: responseText };
    } catch (error) {
      if (attempt === 2) return { kind: "http-error", reason: label + " network error: " + String(error).slice(0, 180) };
      const backoff = 5_000 * (attempt + 1);
      console.warn(label + " network error; retrying in " + backoff + " ms: " + String(error).slice(0, 180));
      await new Promise((resolve) => setTimeout(resolve, backoff));
    }
  }
  return { kind: "http-error", reason: label + " request failed after retries" };
}

function parseCatalogueResponseStatus(responseText, httpStatus, label) {
  const text = String(responseText ?? "");
  if (httpStatus === 403 && /error code:\s*1005|error\s*1005/i.test(text)) return { kind: "blocked", reason: label + " Cloudflare ASN error 1005" };
  if (httpStatus === 403) return { kind: "blocked", reason: label + " HTTP 403" };
  if (httpStatus === 429 || /error code:\s*1015|error\s*1015/i.test(text)) return { kind: "rate-limited", reason: label + " rate limit response" };
  if (httpStatus < 200 || httpStatus >= 300) return { kind: "http-error", reason: label + " HTTP " + httpStatus };
  if (!text.trim() || text.trim() === "-1") return { kind: "empty" };
  return null;
}

function parseListDirectoryResponse(responseText, httpStatus, sort) {
  const status = parseCatalogueResponseStatus(responseText, httpStatus, "List directory");
  if (status) return status;
  const sections = String(responseText).split("#");
  if (sections.length < 4) return { kind: "invalid", reason: "List directory response did not contain all expected sections." };
  const creators = new Map();
  for (const item of (sections[1] || "").split("|")) {
    if (!item) continue;
    const fields = item.split(":");
    if (/^\d+$/.test(fields[0] || "") && fields[1]) creators.set(String(fields[0]), fields[1]);
  }
  const lists = [];
  for (const item of (sections[0] || "").split("|")) {
    if (!item) continue;
    const fields = parsePairs(item);
    const id = String(fields[1] || "");
    if (!/^\d{1,12}$/.test(id)) continue;
    let description = "";
    try {
      description = fields[3] ? Buffer.from(String(fields[3]), "base64url").toString("utf8").slice(0, 1000) : "";
    } catch {}
    const creatorId = String(fields[49] || "");
    lists.push({
      id,
      name: String(fields[2] || "").slice(0, 200),
      description,
      creatorId,
      creator: String(fields[50] || creators.get(creatorId) || "").slice(0, 100),
      downloads: Number(fields[10] || 0) || 0,
      likes: Number(fields[14] || 0) || 0,
      levelIds: String(fields[51] || "").split(",").filter((value) => /^\d{1,12}$/.test(value)),
      sourceType: sort.type,
      sourceName: sort.name,
    });
  }
  const pageInfo = parsePageInfo(sections[2]);
  if (!pageInfo) return { kind: "invalid", reason: "List directory page information was missing or malformed." };
  return { kind: "ok", lists, ...pageInfo };
}

function parseMapPackResponse(responseText, httpStatus) {
  const status = parseCatalogueResponseStatus(responseText, httpStatus, "Map pack catalogue");
  if (status) return status;
  const sections = String(responseText).split("#");
  if (sections.length < 3) return { kind: "invalid", reason: "Map pack response did not contain all expected sections." };
  const packs = [];
  for (const item of (sections[0] || "").split("|")) {
    if (!item) continue;
    const fields = parsePairs(item);
    const id = String(fields[1] || "");
    if (!/^\d{1,12}$/.test(id)) continue;
    packs.push({
      id,
      name: String(fields[2] || "").slice(0, 200),
      levelIds: String(fields[3] || "").split(",").filter((value) => /^\d{1,12}$/.test(value)),
    });
  }
  const pageInfo = parsePageInfo(sections[1]);
  if (!pageInfo) return { kind: "invalid", reason: "Map pack page information was missing or malformed." };
  return { kind: "ok", packs, ...pageInfo };
}

function parseGauntletsResponse(responseText, httpStatus) {
  const status = parseCatalogueResponseStatus(responseText, httpStatus, "Gauntlet catalogue");
  if (status) return status;
  const sections = String(responseText).split("#");
  if (sections.length < 2) return { kind: "invalid", reason: "Gauntlet response did not contain its catalogue and hash." };
  const gauntlets = [];
  for (const item of (sections[0] || "").split("|")) {
    if (!item) continue;
    const fields = parsePairs(item);
    const id = String(fields[1] || "");
    if (!/^\d{1,12}$/.test(id)) continue;
    gauntlets.push({
      id,
      levelIds: String(fields[3] || "").split(",").filter((value) => /^\d{1,12}$/.test(value)),
    });
  }
  return { kind: "ok", gauntlets };
}

function commonBoomlingsBody(extra = {}) {
  return new URLSearchParams({
    secret: COMMON_SECRET,
    gameVersion: "22",
    binaryVersion: "51",
    ...extra,
  });
}

function parseLevelLookupResponse(responseText, httpStatus, requestedId) {
  const text = String(responseText ?? "");
  if (httpStatus === 403 && /error code:\s*1005|error\s*1005/i.test(text)) {
    return { kind: "blocked", reason: "Cloudflare ASN error 1005 during type-19 level lookup" };
  }
  if (httpStatus === 403) return { kind: "blocked", reason: "HTTP 403 during type-19 level lookup" };
  if (httpStatus === 429 || /error code:\s*1015|error\s*1015/i.test(text)) {
    return { kind: "rate-limited", reason: "Boomlings rate limit during type-19 level lookup" };
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { kind: "http-error", reason: "Type-19 level lookup HTTP " + httpStatus };
  }
  if (text.trim() === "-1") {
    return { kind: "rejected", reason: "getGJLevels21.php type=19 also returned -1" };
  }
  if (!text.trim()) {
    return { kind: "invalid", reason: "Type-19 level lookup returned an empty response" };
  }

  const parsed = parseCatalogueResponse(text, httpStatus, { type: LEVEL_ID_LOOKUP_TYPE, name: "queued-level-id-lookup" });
  if (parsed.kind !== "ok") return parsed;
  const record = parsed.records.find((item) => item.id === requestedId);
  return record
    ? { kind: "found", record, total: parsed.total }
    : { kind: "not-found", total: parsed.total };
}

async function lookupLevelMetadata(id) {
  const body = commonBoomlingsBody({
    gdw: "0", type: String(LEVEL_ID_LOOKUP_TYPE), str: id, diff: "-", len: "-", page: "0", total: "0",
  });
  const result = await postBoomlings(CATALOGUE_URL, body, "Level ID lookup " + id);
  if (result.kind === "empty") {
    return String(result.text || "").trim() === "-1"
      ? { kind: "rejected", reason: "getGJLevels21.php type=19 also returned -1" }
      : { kind: "invalid", reason: "Type-19 level lookup returned an empty response" };
  }
  if (result.kind !== "ok") return result;
  return parseLevelLookupResponse(result.text, 200, id);
}

async function requestListDirectory(sort, page) {
  const body = commonBoomlingsBody({ type: String(sort.type), page: String(page), str: "", diff: "-" });
  const result = await postBoomlings(LISTS_URL, body, sort.name);
  return result.kind === "ok" ? parseListDirectoryResponse(result.text, 200, sort) : result;
}
async function requestMapPacks(page) {
  const body = commonBoomlingsBody({ page: String(page) });
  const result = await postBoomlings(MAP_PACKS_URL, body, "Map pack catalogue");
  return result.kind === "ok" ? parseMapPackResponse(result.text, 200) : result;
}
async function requestGauntlets() {
  const body = commonBoomlingsBody({ special: "1", vkey: "51" });
  const result = await postBoomlings(GAUNTLETS_URL, body, "Gauntlet catalogue");
  return result.kind === "ok" ? parseGauntletsResponse(result.text, 200) : result;
}
async function requestContentStatus() {
  const body = commonBoomlingsBody({ special: "1" });
  const result = await postBoomlings(CONTENT_STATUS_URL, body, "Current content status");
  if (result.kind !== "ok") return result;
  const values = String(result.text).trim().split(",").map((value) => Number(value));
  if (values.length < 5 || values.some((value) => !Number.isSafeInteger(value) || value < 0)) {
    return { kind: "invalid", reason: "Current content status was malformed." };
  }
  return {
    kind: "ok",
    dailyNumber: values[0],
    weeklyNumber: values[1],
    eventNumber: values[2],
    gauntletVersion: values[3],
    latestGauntlet: values[4],
  };
}

function decorateCollectionRecords(records, collection) {
  return records.map((record) => ({
    ...record,
    catalogSource: "boomlings-getGJLevels21.php",
    catalogCollectionType: collection.type,
    catalogCollectionId: String(collection.id || ""),
    catalogCollectionName: String(collection.name || "").slice(0, 180),
  }));
}
function addDiscoverySaveCounts(counters, response) {
  counters.inserted += Number(response.saved || 0);
  counters.duplicates += Number(response.duplicates || 0);
  counters.deferred += Number(response.deferred || 0);
}

async function fetchCollectionLevelIds(token, ids, collection, counters) {
  const uniqueIds = [...new Set((ids || []).map(String).filter((id) => /^\d{1,12}$/.test(id)))];
  for (let offset = 0; offset < uniqueIds.length; offset += 10) {
    const batch = uniqueIds.slice(offset, offset + 10);
    const result = await fetchCataloguePage({
      type: LEVEL_ID_LOOKUP_TYPE,
      name: collection.sortName || collection.type + "-level-ids",
      stateKey: "collection:" + collection.type,
      str: batch.join(","),
      catalogSource: "boomlings-getGJLevels21.php:type=19",
    }, 0);
    counters.pageRequests += 1;
    if (["blocked", "rate-limited", "http-error", "invalid"].includes(result.kind)) {
      return { ok: false, disabled: true, reason: result.reason };
    }
    if (result.records?.length) {
      const decorated = decorateCollectionRecords(result.records, collection);
      counters.discovered += decorated.length;
      const saved = await sendDiscoveredRecords(token, decorated);
      addDiscoverySaveCounts(counters, saved);
      if (Number(saved.deferred || 0) > 0) return { ok: false, capacityDeferred: true };
    }
    await new Promise((resolve) => setTimeout(resolve, CATALOGUE_DELAY_MS));
  }
  return { ok: true };
}

function updateDirectoryCursor(state, sort, result, page) {
  const pages = result.amount > 0 ? Math.ceil(result.total / result.amount) : 0;
  let nextPage = page + 1;
  if (pages <= 1) nextPage = 0;
  else if (nextPage >= pages) nextPage = 1;
  state.listDirectories[String(sort.type)] = {
    nextPage,
    total: result.total,
    lastPageAt: new Date().toISOString(),
  };
}

async function scanListDirectories(token, state, counters) {
  // The Lists button is refreshed each cycle; its saved page cursor continues
  // deeper into the directory. Another category is rotated each cycle.
  const mainSort = { type: 6, name: "lists-button" };
  const mainProgress = state.listDirectories["6"] || { nextPage: 1 };
  const pages = [{ sort: mainSort, page: 0, head: true }];
  if (Number(mainProgress.nextPage || 0) > 0) pages.push({ sort: mainSort, page: mainProgress.nextPage, head: false });

  const rotation = Number(state.listDirectoryRotation || 0) % LIST_DIRECTORY_SORTS.length;
  const secondary = LIST_DIRECTORY_SORTS[rotation];
  const secondaryProgress = state.listDirectories[String(secondary.type)] || { nextPage: 0 };
  pages.push({ sort: secondary, page: Number(secondaryProgress.nextPage || 0), head: false });
  state.listDirectoryRotation = (rotation + 1) % LIST_DIRECTORY_SORTS.length;

  for (const work of pages) {
    const result = await requestListDirectory(work.sort, work.page);
    counters.pageRequests += 1;
    if (["blocked", "rate-limited", "http-error", "invalid"].includes(result.kind)) {
      return { ok: false, disabled: true, reason: result.reason };
    }
    if (result.kind === "ok") {
      for (const list of result.lists) {
        const existing = state.listPages[list.id];
        const staleComplete = existing?.complete &&
          Date.now() - Date.parse(existing.completedAt || "1970-01-01T00:00:00.000Z") > 30 * 24 * 60 * 60 * 1_000;
        state.listPages[list.id] = {
          id: list.id, name: list.name, creator: list.creator, downloads: list.downloads, likes: list.likes,
          sourceType: list.sourceType, sourceName: list.sourceName,
          priority: list.sourceType === 6 ? 0 : list.sourceType === 4 ? 1 : list.sourceType === 3 ? 2 : 3,
          nextPage: staleComplete ? 0 : Number(existing?.nextPage || 0),
          complete: staleComplete ? false : Boolean(existing?.complete),
          completedAt: staleComplete ? null : (existing?.completedAt || null),
          lastProcessedAt: existing?.lastProcessedAt || null,
        };
      }
      if (!work.head || (work.sort.type === 6 && work.page > 0)) updateDirectoryCursor(state, work.sort, result, work.page);
    } else if (!work.head) {
      state.listDirectories[String(work.sort.type)] = { nextPage: 0, total: 0, lastPageAt: new Date().toISOString() };
    }
    await writeDiscoveryState(state);
    console.log("LISTS " + work.sort.name + " page " + work.page + ": " + (result.lists?.length || 0) + " lists.");
    await new Promise((resolve) => setTimeout(resolve, CATALOGUE_DELAY_MS));
  }
  return { ok: true };
}

async function processListPages(token, state, counters) {
  const pending = Object.values(state.listPages || {})
    .filter((item) => item && !item.complete && /^\d{1,12}$/.test(String(item.id)))
    .sort((a, b) => Number(a.priority || 0) - Number(b.priority || 0) ||
      String(a.lastProcessedAt || "").localeCompare(String(b.lastProcessedAt || "")) ||
      String(a.id).localeCompare(String(b.id)))
    .slice(0, MAX_LIST_PAGES_PER_CYCLE);
  for (const list of pending) {
    const page = Number.isSafeInteger(list.nextPage) ? list.nextPage : 0;
    const result = await fetchCataloguePage({
      type: 25,
      name: "level-list-" + list.id,
      stateKey: "list-content:" + list.id,
      str: String(list.id),
      catalogSource: "boomlings-getGJLevels21.php:type=25",
    }, page);
    counters.pageRequests += 1;
    if (["blocked", "rate-limited", "http-error", "invalid"].includes(result.kind)) {
      return { ok: false, disabled: true, reason: result.reason };
    }
    if (result.records?.length) {
      const decorated = decorateCollectionRecords(result.records, {
        type: "level-list", id: list.id, name: list.name || ("List " + list.id),
      });
      counters.discovered += decorated.length;
      const saved = await sendDiscoveredRecords(token, decorated);
      addDiscoverySaveCounts(counters, saved);
      if (Number(saved.deferred || 0) > 0) {
        list.lastProcessedAt = new Date().toISOString();
        await writeDiscoveryState(state);
        return { ok: false, capacityDeferred: true };
      }
    }
    const totalPages = result.kind === "ok" && result.amount > 0 ? Math.ceil(result.total / result.amount) : 0;
    const hasNext = result.kind === "ok" && totalPages > page + 1;
    list.nextPage = hasNext ? page + 1 : 0;
    list.complete = !hasNext;
    list.completedAt = list.complete ? new Date().toISOString() : null;
    list.lastProcessedAt = new Date().toISOString();
    await writeDiscoveryState(state);
    console.log("LEVEL LIST " + list.id + " " + (list.name || "") + " page " + page +
      ": " + (result.records?.length || 0) + " levels.");
    await new Promise((resolve) => setTimeout(resolve, CATALOGUE_DELAY_MS));
  }

  const keys = Object.keys(state.listPages || {});
  if (keys.length > 10_000) {
    const removable = keys.map((id) => state.listPages[id])
      .filter((item) => item?.complete)
      .sort((a, b) => String(a.completedAt || "").localeCompare(String(b.completedAt || "")));
    for (const item of removable.slice(0, Math.max(0, keys.length - 8_000))) delete state.listPages[item.id];
  }
  return { ok: true };
}

async function scanMapPacks(token, state, counters) {
  const progress = state.mapPacks || { nextPage: 0 };
  const pages = [0];
  const cursorPage = Number.isSafeInteger(progress.nextPage) ? progress.nextPage : 0;
  if (cursorPage > 0 && !pages.includes(cursorPage)) pages.push(cursorPage);

  for (const page of pages) {
    const result = await requestMapPacks(page);
    counters.pageRequests += 1;
    if (["blocked", "rate-limited", "http-error", "invalid"].includes(result.kind)) {
      return { ok: false, disabled: true, reason: result.reason };
    }
    if (result.kind === "ok") {
      const associations = new Map();
      for (const pack of result.packs) {
        for (const id of pack.levelIds) {
          const values = associations.get(id) || [];
          values.push({ id: pack.id, name: pack.name });
          associations.set(id, values);
        }
      }
      const ids = [...associations.keys()];
      for (let offset = 0; offset < ids.length; offset += 10) {
        const batch = ids.slice(offset, offset + 10);
        const levels = await fetchCataloguePage({
          type: LEVEL_ID_LOOKUP_TYPE, name: "map-pack-levels", stateKey: "map-pack-levels",
          str: batch.join(","), catalogSource: "boomlings-getGJMapPacks21.php",
        }, 0);
        counters.pageRequests += 1;
        if (["blocked", "rate-limited", "http-error", "invalid"].includes(levels.kind)) {
          return { ok: false, disabled: true, reason: levels.reason };
        }
        if (levels.records?.length) {
          const decorated = levels.records.map((record) => {
            const memberships = associations.get(record.id) || [];
            return {
              ...record,
              catalogCollectionType: "map-pack",
              catalogCollectionId: memberships.map((item) => item.id).join(","),
              catalogCollectionName: memberships.map((item) => item.name).filter(Boolean).join("; ").slice(0, 180),
              catalogSource: "boomlings-getGJMapPacks21.php",
            };
          });
          counters.discovered += decorated.length;
          const saved = await sendDiscoveredRecords(token, decorated);
          addDiscoverySaveCounts(counters, saved);
          if (Number(saved.deferred || 0) > 0) return { ok: false, capacityDeferred: true };
        }
        await new Promise((resolve) => setTimeout(resolve, CATALOGUE_DELAY_MS));
      }

      const totalPages = result.amount > 0 ? Math.ceil(result.total / result.amount) : 0;
      state.mapPacks = {
        nextPage: totalPages > 1 ? (page + 1 < totalPages ? page + 1 : 1) : 0,
        total: result.total,
        lastPageAt: new Date().toISOString(),
      };
    } else if (page > 0) {
      state.mapPacks = { ...progress, nextPage: 0, lastPageAt: new Date().toISOString() };
    }
    await writeDiscoveryState(state);
    console.log("MAP PACKS page " + page + ": " + (result.packs?.length || 0) + " packs.");
    await new Promise((resolve) => setTimeout(resolve, CATALOGUE_DELAY_MS));
  }
  return { ok: true };
}

async function scanGauntlets(token, state, contentStatus, counters) {
  const progress = state.gauntlets || {};
  const changed = contentStatus && (
    Number(progress.gauntletVersion) !== contentStatus.gauntletVersion ||
    Number(progress.latestGauntlet) !== contentStatus.latestGauntlet
  );
  const stale = !progress.lastScanAt ||
    Date.now() - Date.parse(progress.lastScanAt) >= GAUNTLET_REFRESH_MS;
  if (!changed && !stale) return { ok: true, skipped: true };

  const result = await requestGauntlets();
  counters.pageRequests += 1;
  if (["blocked", "rate-limited", "http-error", "invalid"].includes(result.kind)) {
    return { ok: false, disabled: true, reason: result.reason };
  }
  if (result.kind !== "ok") return { ok: true, skipped: true, reason: "No gauntlet catalogue returned." };

  const associations = new Map();
  for (const gauntlet of result.gauntlets) {
    for (const id of gauntlet.levelIds) {
      const values = associations.get(id) || [];
      values.push(gauntlet.id);
      associations.set(id, values);
    }
  }
  const ids = [...associations.keys()];
  for (let offset = 0; offset < ids.length; offset += 10) {
    const batch = ids.slice(offset, offset + 10);
    const levels = await fetchCataloguePage({
      type: LEVEL_ID_LOOKUP_TYPE, name: "gauntlet-levels", stateKey: "gauntlet-levels",
      str: batch.join(","), catalogSource: "boomlings-getGJGauntlets21.php",
    }, 0);
    counters.pageRequests += 1;
    if (["blocked", "rate-limited", "http-error", "invalid"].includes(levels.kind)) {
      return { ok: false, disabled: true, reason: levels.reason };
    }
    if (levels.records?.length) {
      const decorated = levels.records.map((record) => ({
        ...record,
        catalogCollectionType: "gauntlet",
        catalogCollectionId: (associations.get(record.id) || []).join(","),
        catalogCollectionName: "Gauntlet collection",
        catalogSource: "boomlings-getGJGauntlets21.php",
      }));
      counters.discovered += decorated.length;
      const saved = await sendDiscoveredRecords(token, decorated);
      addDiscoverySaveCounts(counters, saved);
      if (Number(saved.deferred || 0) > 0) return { ok: false, capacityDeferred: true };
    }
    await new Promise((resolve) => setTimeout(resolve, CATALOGUE_DELAY_MS));
  }

  state.gauntlets = {
    lastScanAt: new Date().toISOString(),
    gauntletVersion: contentStatus?.gauntletVersion ?? progress.gauntletVersion ?? null,
    latestGauntlet: contentStatus?.latestGauntlet ?? progress.latestGauntlet ?? null,
    gauntletCount: result.gauntlets.length,
    levelIdCount: ids.length,
  };
  await writeDiscoveryState(state);
  console.log("GAUNTLETS scanned " + result.gauntlets.length + " groups and " + ids.length + " unique level IDs.");
  return { ok: true };
}

async function runCatalogueDiscovery(token, pagesPerSort) {
  const state = await readDiscoveryState();
  const counters = { pageRequests: 0, discovered: 0, inserted: 0, duplicates: 0, deferred: 0 };
  const work = [];
  let capacityDeferred = false;

  console.log("Starting broad public Geometry Dash discovery across " + CATALOGUE_SORTS.length +
    " ranked/filter searches, Daily/Weekly/Event history, Featured, Lists, Gauntlets and Map Packs.");
  console.log("All official Boomlings requests are sequential and spaced at least " + CATALOGUE_DELAY_MS + " ms apart.");

  for (const sort of CATALOGUE_SORTS) {
    const key = catalogueStateKey(sort);
    const progress = state.sorts[key] || {};
    if (sort.keepScanning) work.push({ sort, page: 0, head: true });
    if (progress.complete && !sort.keepScanning) continue;
    let page = Number.isSafeInteger(progress.nextPage) ? progress.nextPage : (sort.keepScanning ? 1 : 0);
    if (sort.keepScanning && page === 0) page = 1;
    for (let index = 0; index < pagesPerSort; index += 1) work.push({ sort, page: page + index, head: false });
  }

  const seenPage = new Set();
  for (const item of work) {
    if (capacityDeferred) break;
    const key = catalogueStateKey(item.sort) + ":" + item.page;
    if (seenPage.has(key)) continue;
    seenPage.add(key);
    const result = await fetchCataloguePage(item.sort, item.page);
    counters.pageRequests += 1;
    if (["blocked", "rate-limited", "http-error", "invalid"].includes(result.kind)) {
      console.error("Catalogue discovery stopped: " + result.reason + ". No alternate route or network was attempted.");
      state.lastRunAt = new Date().toISOString();
      await writeDiscoveryState(state);
      return { ok: false, disabled: true, reason: result.reason, ...counters };
    }
    const stateKey = catalogueStateKey(item.sort);
    const progress = state.sorts[stateKey] || {};
    if (result.kind === "empty") {
      if (!item.head) {
        state.sorts[stateKey] = {
          nextPage: nextCataloguePage(item.sort, progress, result, item.page),
          complete: !item.sort.keepScanning,
          lastPageAt: new Date().toISOString(),
        };
      }
    } else if (result.records.length) {
      counters.discovered += result.records.length;
      const saved = await sendDiscoveredRecords(token, result.records);
      addDiscoverySaveCounts(counters, saved);
      if (!item.head) {
        const hasDeferred = Number(saved.deferred || 0) > 0;
        state.sorts[stateKey] = {
          nextPage: hasDeferred ? item.page : nextCataloguePage(item.sort, progress, result, item.page),
          total: result.total,
          complete: !hasDeferred && !item.sort.keepScanning &&
            item.page + 1 >= Math.ceil(result.total / Math.max(1, result.amount)),
          lastPageAt: new Date().toISOString(),
        };
        if (hasDeferred) capacityDeferred = true;
      } else {
        state.sorts[stateKey] = {
          ...progress,
          nextPage: Math.max(1, Number(progress.nextPage) || 1),
          total: result.total,
          lastHeadAt: new Date().toISOString(),
        };
      }
    } else if (!item.head) {
      state.sorts[stateKey] = {
        nextPage: nextCataloguePage(item.sort, progress, result, item.page),
        total: result.total,
        complete: !item.sort.keepScanning &&
          item.page + 1 >= Math.ceil(result.total / Math.max(1, result.amount)),
        lastPageAt: new Date().toISOString(),
      };
    }
    state.lastRunAt = new Date().toISOString();
    await writeDiscoveryState(state);
    console.log("CATALOGUE " + item.sort.name + " page " + item.page + ": " + result.records.length + " levels.");
    await new Promise((resolve) => setTimeout(resolve, CATALOGUE_DELAY_MS));
  }

  if (!capacityDeferred) {
    const contentStatus = await requestContentStatus();
    counters.pageRequests += 1;
    if (["blocked", "rate-limited", "http-error", "invalid"].includes(contentStatus.kind)) {
      state.lastRunAt = new Date().toISOString();
      await writeDiscoveryState(state);
      return { ok: false, disabled: true, reason: contentStatus.reason, ...counters };
    }
    if (contentStatus.kind === "ok") {
      console.log("CURRENT CONTENT daily=" + contentStatus.dailyNumber +
        " weekly=" + contentStatus.weeklyNumber + " event=" + contentStatus.eventNumber +
        " latestGauntlet=" + contentStatus.latestGauntlet);
    } else {
      console.warn("Current daily/weekly/event status unavailable; challenge history feeds remain enabled.");
    }
    await new Promise((resolve) => setTimeout(resolve, CATALOGUE_DELAY_MS));

    const gauntlets = await scanGauntlets(token, state, contentStatus.kind === "ok" ? contentStatus : null, counters);
    if (gauntlets.disabled) {
      state.lastRunAt = new Date().toISOString();
      await writeDiscoveryState(state);
      return { ok: false, disabled: true, reason: gauntlets.reason, ...counters };
    }
    capacityDeferred = Boolean(gauntlets.capacityDeferred);

    if (!capacityDeferred) {
      const mapPacks = await scanMapPacks(token, state, counters);
      if (mapPacks.disabled) {
        state.lastRunAt = new Date().toISOString();
        await writeDiscoveryState(state);
        return { ok: false, disabled: true, reason: mapPacks.reason, ...counters };
      }
      capacityDeferred = Boolean(mapPacks.capacityDeferred);
    }

    if (!capacityDeferred) {
      const lists = await scanListDirectories(token, state, counters);
      if (lists.disabled) {
        state.lastRunAt = new Date().toISOString();
        await writeDiscoveryState(state);
        return { ok: false, disabled: true, reason: lists.reason, ...counters };
      }
      const listPages = await processListPages(token, state, counters);
      if (listPages.disabled) {
        state.lastRunAt = new Date().toISOString();
        await writeDiscoveryState(state);
        return { ok: false, disabled: true, reason: listPages.reason, ...counters };
      }
      capacityDeferred = Boolean(listPages.capacityDeferred);
    }
  }

  state.lastRunAt = new Date().toISOString();
  await writeDiscoveryState(state);
  const summary = {
    ...counters,
    capacityDeferred,
    listPagesTracked: Object.keys(state.listPages || {}).length,
    mapPackNextPage: state.mapPacks?.nextPage ?? 0,
  };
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

function normalizeRetryIds(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("retryIds must be an array of up to 50 positive numeric level IDs.");
  if (value.length < 1 || value.length > MAX_TARGETED_RETRY_IDS) {
    throw new Error("retryIds must contain between 1 and " + MAX_TARGETED_RETRY_IDS + " level IDs.");
  }
  const ids = value.map((item) => String(item ?? "").trim());
  if (ids.some((id) => !/^\d{1,12}$/.test(id) || id === "0")) {
    throw new Error("retryIds may contain only positive numeric level IDs.");
  }
  return [...new Set(ids)];
}

function buildAcquisitionQueueUrl(excludedIds = new Set(), retryIds = []) {
  const params = new URLSearchParams({ limit: String(QUEUE_PAGE_SIZE) });
  if (excludedIds.size) params.set("exclude", [...excludedIds].join(","));
  if (retryIds.length) params.set("retryIds", retryIds.join(","));
  return "/levels/acquisition-queue?" + params.toString();
}

async function getQueue(token, excludedIds = new Set(), retryIds = []) {
  return await apiRequest(buildAcquisitionQueueUrl(excludedIds, retryIds), token);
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

function buildDownloadBody(id) {
  return new URLSearchParams({
    levelID: id,
    secret: COMMON_SECRET,
    gameVersion: "22",
    binaryVersion: "51",
    dvs: "3", // Windows; matches the verified local client request.
  });
}

async function downloadLevel(id) {
  const body = buildDownloadBody(id);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(BOOMLINGS_URL, {
        method: "POST",
        headers: { "User-Agent": "", "Content-Type": "application/x-www-form-urlencoded" },
        body,
        redirect: "follow",
        signal: AbortSignal.timeout(30_000),
      });
      const responseText = await response.text();
      if ((response.status === 408 || response.status === 425 || response.status >= 500) && attempt < 2) {
        const backoff = 10_000 * (attempt + 1);
        console.warn("Boomlings temporary HTTP " + response.status + "; retrying in " + backoff + " ms.");
        await new Promise((resolve) => setTimeout(resolve, backoff));
        continue;
      }
      return { status: response.status, text: responseText };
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
  const retryIds = normalizeRetryIds(["153529137", "153578988", "153529137"]);
  const maximumRetryIds = normalizeRetryIds(Array.from({ length: 50 }, (_, index) => String(index + 1)));
  if (maximumRetryIds.length !== 50 ||
      retryIds.join(",") !== "153529137,153578988" ||
      normalizeRetryIds(undefined).length !== 0 ||
      !buildAcquisitionQueueUrl(new Set(["1"]), retryIds).includes("retryIds=153529137%2C153578988") ||
      !buildAcquisitionQueueUrl(new Set(["1"]), retryIds).includes("exclude=1")) {
    throw new Error("Self-test failed: targeted retry ID normalization or queue filtering.");
  }
  for (const invalid of ["153529137", [], ["0"], ["not-a-level-id"], Array.from({length: 51}, (_, index) => String(index + 1))]) {
    let rejected = false;
    try { normalizeRetryIds(invalid); } catch { rejected = true; }
    if (!rejected) throw new Error("Self-test failed: invalid targeted retry IDs were accepted.");
  }
  const id = "128";
  const downloadBody = buildDownloadBody(id);
  if (downloadBody.get("levelID") !== id || downloadBody.get("gameVersion") !== "22" ||
      downloadBody.get("binaryVersion") !== "51" || downloadBody.get("dvs") !== "3" ||
      downloadBody.has("inc") || downloadBody.has("accountID") || downloadBody.has("gjp2")) {
    throw new Error("Self-test failed: verified full-client download request fields or safety boundaries.");
  }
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
    "1:128:2:Example:3:VGVzdCBkZXNjcmlwdGlvbg==:5:22:6:123:9:30:10:999:12:4:14:55:15:3:17:0:18:7:35:557117:42:0:43:0:45:500",
    "123:Creator:456",
    "",
    "1:0:1",
    "hash"
  ].join("#");
  const catalogue = parseCatalogueResponse(searchFixture, 200, { type: 4, name: "recent" });
  if (catalogue.kind !== "ok" || catalogue.records.length !== 1 ||
      catalogue.records[0].id !== "128" || catalogue.records[0].author !== "Creator" ||
      catalogue.records[0].difficulty !== "Hard" ||
      catalogue.records[0].officialSong !== 4 || catalogue.records[0].customSong !== "557117" ||
      catalogue.total !== 1) {
    throw new Error("Self-test failed: catalogue parsing: " + JSON.stringify(catalogue));
  }
  const listFixture = [
    "1:123:2:Featured List:3:VGVzdCBsaXN0:10:500:14:25:49:456:50:CreatorName:51:128,129",
    "456:CreatorName:789",
    "10:0:10",
    "hash"
  ].join("#");
  const parsedLists = parseListDirectoryResponse(listFixture, 200, { type: 6, name: "lists-button" });
  if (parsedLists.kind !== "ok" || parsedLists.lists.length !== 1 ||
      parsedLists.lists[0].id !== "123" || parsedLists.lists[0].creator !== "CreatorName" ||
      parsedLists.lists[0].levelIds.join(",") !== "128,129") {
    throw new Error("Self-test failed: list-directory parsing: " + JSON.stringify(parsedLists));
  }
  const mapPackFixture = "1:60:2:Example Pack:3:128,129,130:4:8:5:1#65:0:10#hash";
  const parsedPacks = parseMapPackResponse(mapPackFixture, 200);
  if (parsedPacks.kind !== "ok" || parsedPacks.packs.length !== 1 ||
      parsedPacks.packs[0].id !== "60" || parsedPacks.packs[0].levelIds.length !== 3) {
    throw new Error("Self-test failed: map-pack parsing: " + JSON.stringify(parsedPacks));
  }
  const gauntletFixture = "1:50:3:128,129,130|1:51:3:131,132#hash";
  const parsedGauntlets = parseGauntletsResponse(gauntletFixture, 200);
  if (parsedGauntlets.kind !== "ok" || parsedGauntlets.gauntlets.length !== 2 ||
      parsedGauntlets.gauntlets[0].id !== "50" || parsedGauntlets.gauntlets[1].levelIds[1] !== "132") {
    throw new Error("Self-test failed: gauntlet parsing: " + JSON.stringify(parsedGauntlets));
  }
  const filtered = parseCatalogueResponse(searchFixture, 200, {
    type: 4, name: "recent-platformer", stateKey: "filter:recent-platformer", len: "5"
  });
  if (filtered.kind !== "ok" || filtered.records[0].catalogSortName !== "recent-platformer") {
    throw new Error("Self-test failed: filtered catalogue parsing.");
  }
  const lookupFound = parseLevelLookupResponse(searchFixture, 200, "128");
  const lookupMissing = parseLevelLookupResponse(searchFixture, 200, "999");
  const lookupRejected = parseLevelLookupResponse("-1", 200, "128");
  const lookupBody = commonBoomlingsBody({
    gdw: "0", type: String(LEVEL_ID_LOOKUP_TYPE), str: "128",
    diff: "-", len: "-", page: "0", total: "0",
  });
  if (lookupFound.kind !== "found" || lookupFound.record.id !== "128" ||
      lookupMissing.kind !== "not-found" || lookupRejected.kind !== "rejected" ||
      LEVEL_ID_LOOKUP_TYPE !== 19 || lookupBody.get("type") !== "19" ||
      lookupBody.get("str") !== "128") {
    throw new Error("Self-test failed: type-19 ID lookup classification or request parameters.");
  }
  if (!CATALOGUE_SORTS.some((sort) => sort.name === "featured") ||
      !CATALOGUE_SORTS.some((sort) => sort.name === "daily-current-and-history") ||
      !CATALOGUE_SORTS.some((sort) => sort.name === "most-downloaded") ||
      !CATALOGUE_SORTS.some((sort) => sort.name === "recent-platformer")) {
    throw new Error("Self-test failed: expanded catalogue sort inventory.");
  }
  console.log("SELF-TEST PASSED: song field mapping, ranked and filtered catalogues, Lists, Map Packs, Gauntlets, gzip, ID matching and hash1 validation.");
}

async function processBatch(token, maxLevels, initialQueue, excludedIds, retryIds = []) {
  let acquired = 0;
  let unavailable = 0;
  let metadataLookups = 0;
  let metadataFound = 0;
  let metadataNotFound = 0;
  let metadataRejected = 0;
  let errors = 0;
  let requests = 0;
  let stopReason = null;

  while (requests < maxLevels) {
    const queue = requests === 0 ? initialQueue : await getQueue(token, excludedIds, retryIds);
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
      // A download endpoint -1 is ambiguous. Cross-check the ID through the
      // official public type-19 level lookup before recording the retry state.
      await new Promise((resolve) => setTimeout(resolve, REQUEST_DELAY_MS));
      const lookup = await lookupLevelMetadata(id);
      metadataLookups++;
      if (["blocked", "rate-limited", "http-error", "invalid"].includes(lookup.kind)) {
        errors++;
        stopReason = "The follow-up public type-19 ID lookup could not be verified: " +
          lookup.reason + ". No unavailable cooldown was written.";
        break;
      }

      let detail;
      if (lookup.kind === "found") {
        metadataFound++;
        detail = "downloadGJLevel22 returned -1; public type-19 lookup still found the level" +
          (lookup.record.name ? " (" + lookup.record.name.slice(0, 100) + ")" : "") +
          ". Playable data was not returned; temporary retry only.";
      } else if (lookup.kind === "not-found") {
        metadataNotFound++;
        detail = "downloadGJLevel22 returned -1; public type-19 lookup returned no matching record. This does not prove deletion; temporary retry only.";
      } else {
        metadataRejected++;
        detail = "downloadGJLevel22 and public type-19 lookup both returned -1. Availability is inconclusive; temporary retry only.";
      }

      const marked = await markUnavailable(token, id, detail);
      excludedIds.add(id);
      // Keep a per-session exclusion even if the cooldown write is a no-op.
      while (excludedIds.size > 100) {
        const oldest = excludedIds.values().next().value;
        excludedIds.delete(oldest);
      }
      unavailable++;
      const lookupLabel = lookup.kind === "found"
        ? "public metadata FOUND"
        : lookup.kind === "not-found"
          ? "no public metadata match"
          : "type-19 lookup also returned -1";
      if (marked.updated) {
        console.log("DOWNLOAD UNAVAILABLE " + id + ": " + lookupLabel +
          " (six-hour retry cooldown set; row remains pending)");
      } else {
        console.log("DOWNLOAD UNAVAILABLE " + id + ": " + lookupLabel +
          " (cooldown write not confirmed; skipped for this session)");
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

  const summary = {
    requests, acquired, unavailable, metadataLookups, metadataFound, metadataNotFound, metadataRejected, errors,
    targetedRetryIdsCount: retryIds.length, stopReason
  };
  console.log("SUMMARY " + JSON.stringify({
    ...summary,
    note: "Imported level data remains pending until the existing hourly Internet Archive uploader verifies and archives it.",
  }));
  return summary;
}

export async function runAcquisitionBatch(options = {}) {
  const token = String(process.env.GDLA_ADMIN_TOKEN || "").trim();
  if (!token) throw new Error("GDLA_ADMIN_TOKEN is not configured in the Railway service.");

  const retryIds = normalizeRetryIds(options.retryIds);
  const maxLevels = Number(options.maxLevels ?? process.env.MAX_LEVELS_PER_RUN ?? 5);
  const maxAllowedLevels = retryIds.length ? MAX_TARGETED_LEVELS_PER_RUN : 10;
  if (!Number.isSafeInteger(maxLevels) || maxLevels < 1 || maxLevels > maxAllowedLevels) {
    throw new Error(retryIds.length
      ? "Targeted maxLevels must be an integer from 1 to " + MAX_TARGETED_LEVELS_PER_RUN + "."
      : "maxLevels must be an integer from 1 to 10 unless retryIds are supplied.");
  }
  const discover = options.discover !== false;
  const discoveryOnly = options.discoveryOnly === true;
  if (discoveryOnly && !discover) throw new Error("discoveryOnly requires discover=true.");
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

  if (discoveryOnly) {
    const summary = {
      startedAt,
      completedAt: new Date().toISOString(),
      queueEmpty: null,
      discoveryOnly: true,
      discovery,
      acquisition: { skipped: true, reason: "catalogue discovery-only run" },
    };
    console.log("GDLA_ACQUISITION_RESULT " + JSON.stringify(summary));
    return summary;
  }

  const excludedUnavailableIds = new Set();
  if (retryIds.length) {
    console.log("Targeted retry mode: only " + retryIds.length +
      " supplied IDs are eligible; the six-hour cooldown is bypassed only for those IDs.");
  }
  const initial = await getQueue(token, excludedUnavailableIds, retryIds);
  if (!Array.isArray(initial.items)) throw new Error("Archive API did not return an acquisition queue.");

  if (!initial.items.length) {
    const summary = {
      startedAt,
      completedAt: new Date().toISOString(),
      eligibleCount: Number(initial.eligibleCount || 0),
      queueEmpty: true,
      discovery,
      acquisition: {
        requests: 0, acquired: 0, unavailable: 0, errors: 0,
        targetedRetryIdsCount: retryIds.length,
        targetedStatuses: Array.isArray(initial.targetedStatuses) ? initial.targetedStatuses : [],
        stopReason: null
      }
    };
    console.log("GDLA_ACQUISITION_RESULT " + JSON.stringify(summary));
    return summary;
  }

  if (retryIds.length) {
    console.log("TARGETED_RETRY_PREFLIGHT " + JSON.stringify(initial.targetedStatuses || []));
  }
  console.log("Eligible missing-data levels: " + String(initial.eligibleCount ?? initial.items.length));
  console.log("Maximum this invocation: " + maxLevels);
  console.log("Boomlings playable downloads remain sequential and at least five seconds apart.");
  const acquisition = await processBatch(token, maxLevels, initial, excludedUnavailableIds, retryIds);
  if (retryIds.length) acquisition.targetedStatuses = Array.isArray(initial.targetedStatuses) ? initial.targetedStatuses : [];
  const summary = {
    startedAt,
    completedAt: new Date().toISOString(),
    eligibleCount: Number(initial.eligibleCount || 0),
    targetedRetryIdsCount: retryIds.length,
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
