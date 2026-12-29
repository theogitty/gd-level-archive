// Official, public Geometry Dash server API helpers used by GDLA workers.
// Request formats documented at https://boomlings.dev/endpoints.
const API = "https://www.boomlings.com/database/";
const SECRET = "Wmfd2893gb7";
const REQUEST_SPACING_MS = 600;
let requestGate = Promise.resolve();
let lastRequestAt = 0;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function paceRequest() {
  let release;
  const turn = new Promise((resolve) => { release = resolve; });
  const previous = requestGate;
  requestGate = previous.then(() => turn);
  await previous;
  const wait = Math.max(0, lastRequestAt + REQUEST_SPACING_MS - Date.now());
  if (wait) await pause(wait);
  lastRequestAt = Date.now();
  release();
}

function shortBody(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, 180);
}

export async function postBoomlings(endpoint, values = {}, options = {}) {
  if (!/^[A-Za-z0-9]+\.php$/.test(String(endpoint))) {
    throw new Error("Invalid Boomlings endpoint name.");
  }
  const attempts = Math.max(1, Math.min(4, Number(options.attempts || 3)));
  const form = new URLSearchParams({
    secret: SECRET,
    gameVersion: "22",
    binaryVersion: "51",
    ...Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)])),
  });
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await paceRequest();
      const response = await (options.fetchImpl || fetch)(API + endpoint, {
        method: "POST",
        headers: {
          accept: "text/plain",
          "content-type": "application/x-www-form-urlencoded",
          "user-agent": "",
        },
        body: form,
        signal: AbortSignal.timeout(Number(options.timeoutMs || 20000)),
      });
      const body = await response.text();
      if (response.ok) return body;
      const message = "Boomlings " + endpoint + " returned HTTP " + response.status +
        (body.trim() ? ": " + shortBody(body) : ".");
      const retryable = response.status === 408 || response.status === 425 ||
        response.status === 429 || response.status >= 500;
      if (!retryable || attempt + 1 >= attempts) throw new Error(message);
      const retryAfter = Number(response.headers.get("retry-after") || 0);
      await pause(Math.min(10000, Math.max(500 * (attempt + 1), retryAfter * 1000)));
      lastError = new Error(message);
    } catch (error) {
      lastError = error;
      const message = String(error?.message || error);
      const retryable = /fetch failed|network|timeout|timed out|HTTP 408|HTTP 425|HTTP 429|HTTP 5\d\d/i.test(message);
      if (!retryable || attempt + 1 >= attempts) throw error;
      await pause(Math.min(8000, 500 * (attempt + 1)));
    }
  }
  throw lastError || new Error("Boomlings request failed.");
}

function parsePairs(value, separator = ":") {
  const parts = String(value || "").split(separator);
  const fields = Object.create(null);
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const key = parts[index];
    if (/^\d+$/.test(key)) fields[key] = parts[index + 1];
  }
  return fields;
}

function decodeBase64(value) {
  const raw = String(value || "");
  if (!raw) return "";
  try {
    const binary = atob(raw);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return "";
  }
}

function normalizeUserFields(fields) {
  const playerID = String(fields["2"] || "").trim();
  const username = String(fields["1"] || "").trim();
  if (!/^[0-9]{1,12}$/.test(playerID) || !username) return null;
  const visibility = fields["50"] === undefined ? "unknown"
    : ({ "0": "all", "1": "friends", "2": "none" })[String(fields["50"])] || "unknown";
  return {
    playerID,
    username,
    accountID: String(fields["16"] || "").trim(),
    stars: Number(fields["3"] || 0),
    demons: Number(fields["4"] || 0),
    creatorPoints: Number(fields["8"] || 0),
    icon: String(fields["21"] ?? fields["9"] ?? ""),
    ship: String(fields["22"] ?? ""),
    ball: String(fields["23"] ?? ""),
    ufo: String(fields["24"] ?? ""),
    wave: String(fields["25"] ?? ""),
    robot: String(fields["26"] ?? ""),
    spider: String(fields["43"] ?? ""),
    swing: String(fields["53"] ?? ""),
    jetpack: String(fields["54"] ?? ""),
    deathEffect: String(fields["48"] ?? ""),
    color1: Number(fields["10"] || 0),
    color2: Number(fields["11"] || 0),
    color3: Number(fields["51"] || 0),
    iconType: Number(fields["14"] || 0),
    glow: fields["28"] === "1",
    commentHistory: visibility,
    profileSource: "Boomlings getGJUserInfo20.php",
    rawFields: fields,
  };
}

export function parseBoomlingsUser(raw) {
  const body = String(raw || "").trim();
  if (!body || body === "-1" || body.startsWith("-")) return null;
  return normalizeUserFields(parsePairs(body.split("#", 1)[0].split("|", 1)[0]));
}

function difficultyName(fields) {
  if (fields["25"] === "1") return "Auto";
  if (fields["17"] === "1") {
    return ({ "3": "Easy Demon", "4": "Medium Demon", "0": "Hard Demon",
      "5": "Insane Demon", "6": "Extreme Demon" })[String(fields["43"])] || "Demon";
  }
  // Key 8 is the difficulty denominator. A zero denominator means N/A
  // even when an old numerator value is still present in key 9.
  if (Number(fields["8"] || 0) <= 0) return "Unrated";
  return ({ "10": "Easy", "20": "Normal", "30": "Hard", "40": "Harder",
    "50": "Insane" })[String(fields["9"])] || "Unrated";
}

function formatGameVersion(value) {
  const version = Number(value || 0);
  if (!Number.isFinite(version) || version <= 0) return "";
  // GD 1.0-1.6 use server versions 1-7; 1.7 uses 10.
  if (Number.isInteger(version) && version >= 1 && version <= 7) {
    return "1." + (version - 1);
  }
  if (version === 10) return "1.7";
  return (version / 10).toFixed(1);
}

function normalizeLevelFields(fields, creators) {
  const id = String(fields["1"] || "").trim();
  if (!/^[0-9]{1,12}$/.test(id) || id === "0") return null;
  const playerID = String(fields["6"] || "").trim();
  const creator = creators.get(playerID);
  const version = Number(fields["13"] || 0);
  const exactUploadTime = Number(fields["62"] || 0);
  return {
    id,
    name: String(fields["2"] || ""),
    title: String(fields["2"] || ""),
    description: decodeBase64(fields["3"]),
    likes: Number(fields["14"] || 0),
    author: String(creator?.username || ""),
    playerID,
    accountID: String(creator?.accountID || ""),
    difficulty: difficultyName(fields),
    length: ({ "0": "Tiny", "1": "Short", "2": "Medium", "3": "Long", "4": "XL", "5": "Platformer" })[String(fields["15"])] || "",
    stars: Number(fields["18"] || 0),
    gameVersion: formatGameVersion(version),
    downloads: Number(fields["10"] || 0),
    version: Number(fields["5"] || 1),
    officialSong: Number(fields["12"] || 0),
    customSong: String(fields["35"] || "0"),
    twoPlayer: fields["31"] === "1",
    auto: fields["25"] === "1",
    verifiedCoins: fields["38"] === "1",
    starsRequested: Number(fields["39"] || 0),
    epicValue: Number(fields["42"] || 0),
    demonType: Number(fields["43"] || 0),
    objects: Number(fields["45"] || 0),
    timestamp: exactUploadTime > 0 ? exactUploadTime * 1000 : 0,
    uploadDate: exactUploadTime > 0 ? new Date(exactUploadTime * 1000).toISOString() : "",
    submissionMethod: "creator-profile-likes",
  };
}

export function parseBoomlingsLevelPage(raw) {
  const body = String(raw || "").trim();
  if (!body || body === "-1") return { rows: [], total: 0, offset: 0, pageSize: 0, hasMore: false };
  const sections = body.split("#");
  const creatorRows = String(sections[1] || "").split("|").filter(Boolean);
  const creators = new Map();
  for (const entry of creatorRows) {
    const [playerID, username, accountID] = entry.split(":");
    if (/^[0-9]{1,12}$/.test(String(playerID || ""))) {
      creators.set(String(playerID), { username: String(username || ""), accountID: String(accountID || "") });
    }
  }
  const rawLevels = String(sections[0] || "").split("|").filter(Boolean);
  const rows = rawLevels.map((entry) => normalizeLevelFields(parsePairs(entry), creators)).filter(Boolean);
  const pageInfo = String(sections[3] || "").split(":");
  const total = Number(pageInfo[0] || 0);
  const offset = Number(pageInfo[1] || 0);
  const pageSize = Number(pageInfo[2] || rows.length || 0);
  return {
    rows,
    total: Number.isFinite(total) ? total : 0,
    offset: Number.isFinite(offset) ? offset : 0,
    pageSize: Number.isFinite(pageSize) ? pageSize : rows.length,
    hasMore: rows.length > 0 && Number.isFinite(total) && offset + rows.length < total,
  };
}

function parseTildePairs(value) {
  return parsePairs(value, "~");
}

export function parseBoomlingsCommentPage(raw, accountComments = false) {
  const body = String(raw || "").trim();
  if (!body || body === "-1") return { rows: [], total: 0, offset: 0, pageSize: 0, hasMore: false };
  const sections = body.split("#");
  const pageInfo = String(sections[1] || "").split(":");
  const rows = String(sections[0] || "").split("|").filter(Boolean).map((entry) => {
    const commentFields = parseTildePairs(entry.split(":", 1)[0]);
    const content = decodeBase64(commentFields["2"] || "");
    return {
      commentID: String(commentFields["6"] || ""),
      levelID: accountComments ? "" : String(commentFields["1"] || ""),
      levelURL: !accountComments && /^\d{1,12}$/.test(String(commentFields["1"] || ""))
        ? "https://gdbrowser.com/" + commentFields["1"] : "",
      likes: Number(commentFields["4"] || 0),
      date: String(commentFields["9"] || ""),
      timestamp: Number(commentFields["15"] || 0),
      content,
      source: accountComments ? "Boomlings getGJAccountComments20.php" : "Boomlings getGJCommentHistory.php",
    };
  }).filter((row) => row.commentID || row.content || row.levelID);
  const total = Number(pageInfo[0] || 0);
  const offset = Number(pageInfo[1] || 0);
  const pageSize = Number(pageInfo[2] || rows.length || 0);
  return {
    rows,
    total: Number.isFinite(total) ? total : rows.length,
    offset: Number.isFinite(offset) ? offset : 0,
    pageSize: Number.isFinite(pageSize) ? pageSize : rows.length,
    hasMore: rows.length > 0 && Number.isFinite(total) && offset + rows.length < total,
  };
}

export async function fetchBoomlingsUser(identifier, options = {}) {
  const kind = options.kind || "name";
  let user;
  if (kind === "account") {
    const raw = await postBoomlings("getGJUserInfo20.php", { targetAccountID: identifier }, options);
    user = parseBoomlingsUser(raw);
  } else {
    const raw = await postBoomlings("getGJUsers20.php", { str: identifier, page: 0, total: 0 }, options);
    user = parseBoomlingsUser(raw);
    if (user?.accountID && /^[1-9][0-9]{0,11}$/.test(user.accountID)) {
      try {
        const detailed = await postBoomlings("getGJUserInfo20.php", { targetAccountID: user.accountID }, options);
        user = parseBoomlingsUser(detailed) || user;
      } catch {
        // The public search result is enough to identify the profile if the
        // richer info endpoint is temporarily unavailable.
      }
    }
  }
  return user;
}

export async function fetchBoomlingsLevelPage(playerID, page = 0, options = {}) {
  const raw = await postBoomlings("getGJLevels21.php", {
    type: 5, str: playerID, page, total: 0, diff: "-", len: "-",
    uncompleted: 0, onlyCompleted: 0, featured: 0, original: 0,
    twoPlayer: 0, coins: 0, dvs: 3, gdw: 0,
  }, options);
  return parseBoomlingsLevelPage(raw);
}

export async function fetchBoomlingsLevelById(levelID, options = {}) {
  const raw = await postBoomlings("getGJLevels21.php", {
    type: 10, str: levelID, page: 0, total: 0, diff: "-", len: "-",
    uncompleted: 0, onlyCompleted: 0, featured: 0, original: 0,
    twoPlayer: 0, coins: 0, dvs: 3, gdw: 0,
  }, options);
  return parseBoomlingsLevelPage(raw).rows.find((row) => row.id === String(levelID)) || null;
}

export async function fetchBoomlingsCommentHistory(playerID, page = 0, options = {}) {
  const raw = await postBoomlings("getGJCommentHistory.php", {
    userID: playerID, page, count: 100, mode: 0, total: 0, dvs: 3,
  }, options);
  return parseBoomlingsCommentPage(raw, false);
}

export async function fetchBoomlingsAccountComments(accountID, page = 0, options = {}) {
  const raw = await postBoomlings("getGJAccountComments20.php", {
    accountID, page, count: 20, total: 0, dvs: 3,
  }, options);
  return parseBoomlingsCommentPage(raw, true);
}
