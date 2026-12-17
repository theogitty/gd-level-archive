// Isolated Railway network probe for GDLA.
// Read-only: one public level download request and one public catalogue request.
// No player credentials, Supabase access, queue writes, or Internet Archive uploads.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { gunzipSync, inflateSync, inflateRawSync } from "node:zlib";

const DOWNLOAD_URL = "https://www.boomlings.com/database/downloadGJLevel22.php";
const CATALOGUE_URL = "https://www.boomlings.com/database/getGJLevels21.php";
const COMMON_SECRET = "Wmfd2893gb7";
const HASH_SALT = "xI25fpAapCQg";
const LEVEL_ID = process.env.PROBE_LEVEL_ID || "128";
const PORT = Number.parseInt(process.env.PORT || "3000", 10);
const PROBE_INTERVAL_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20_000;

if (!/^\d{1,12}$/.test(LEVEL_ID) || LEVEL_ID === "0") {
  throw new Error("PROBE_LEVEL_ID must be a positive numeric level ID.");
}
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error("PORT must be a valid TCP port.");
}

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
        if (lastKey !== null) {
          result[lastKey] = String(result[lastKey] ?? "") + separator + item;
        }
      }
    } else if (lastKey !== null) {
      result[lastKey] = item;
    }
    index += 1;
  }
  return result;
}

function makeDownloadHash1(encodedLevelString) {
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

function inspectPlayableData(value) {
  if (typeof value !== "string" || value.length < 10) {
    return { available: false, encodedLength: value?.length ?? 0, decodedLength: 0, encoding: "missing" };
  }

  if (value.includes(";") && value.includes(",")) {
    return { available: true, encodedLength: value.length, decodedLength: value.length, encoding: "plain" };
  }

  try {
    let normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    normalized += "=".repeat((4 - (normalized.length % 4)) % 4);
    const bytes = Buffer.from(normalized, "base64");
    const decoders = [
      ["gzip", gunzipSync],
      ["zlib", inflateSync],
      ["raw-deflate", inflateRawSync]
    ];

    for (const [encoding, decode] of decoders) {
      try {
        const decoded = decode(bytes, { maxOutputLength: 32 * 1024 * 1024 }).toString("utf8");
        if (decoded.length > 10 && decoded.includes(";")) {
          return { available: true, encodedLength: value.length, decodedLength: decoded.length, encoding };
        }
      } catch {
        // Try the next supported compression format.
      }
    }
  } catch {
    // Report unrecognized data below.
  }

  return { available: false, encodedLength: value.length, decodedLength: 0, encoding: "unrecognized" };
}

function inspectDownload(responseText, httpStatus) {
  const sections = responseText.split("#");
  const levelSection = sections[0] || "";
  const hash1 = sections[1] || "";
  const hash2 = sections[2] || "";
  const fields = levelSection ? parsePairs(levelSection) : {};
  const reportedId = fields[1] == null ? null : String(fields[1]);
  const encoded = typeof fields[4] === "string" ? fields[4] : "";
  const playableData = inspectPlayableData(encoded);
  const hash1Present = /^[a-f0-9]{40}$/i.test(hash1);
  const hash1Matches = hash1Present && Boolean(encoded) &&
    makeDownloadHash1(encoded) === hash1.toLowerCase();
  const idMatches = reportedId === LEVEL_ID;
  const isCloudflare1005 = /error code:\s*1005|error\s*1005/i.test(responseText);
  const isLevelRecord = /^\s*1:/.test(levelSection);
  const isRejected = /^\s*-1(?:\s|$)/.test(responseText);

  let diagnosis = "unexpected-response";
  if (httpStatus === 403 && isCloudflare1005) diagnosis = "cloudflare-asn-block-1005";
  else if (httpStatus === 403) diagnosis = "http-403-not-classified";
  else if (httpStatus === 429) diagnosis = "http-429-rate-limited";
  else if (isRejected) diagnosis = "game-server-returned-minus-one";
  else if (httpStatus >= 200 && httpStatus < 300 && isLevelRecord &&
      idMatches && playableData.available && hash1Matches) {
    diagnosis = "playable-level-data-verified";
  } else if (httpStatus >= 200 && httpStatus < 300 && isLevelRecord) {
    diagnosis = "level-record-returned-but-validation-incomplete";
  }

  return {
    httpStatus,
    diagnosis,
    requestedLevelId: LEVEL_ID,
    reportedLevelId: reportedId,
    requestedIdMatches: idMatches,
    playableData,
    hash1Present,
    hash1Matches,
    hash2Present: /^[a-f0-9]{40}$/i.test(hash2),
    note: "hash1 is verified; hash2 is reported as present/absent but is not verified.",
    downloadCountIncrementRequested: false,
    responseBytes: Buffer.byteLength(responseText),
    ...(diagnosis === "unexpected-response" || diagnosis === "http-403-not-classified"
      ? { responsePrefix: responseText.slice(0, 120).replace(/[^\x20-\x7E]/g, "?") }
      : {})
  };
}

function inspectCatalogue(responseText, httpStatus) {
  const text = String(responseText || "");
  if (httpStatus === 403 && /error code:\s*1005|error\s*1005/i.test(text)) {
    return { httpStatus, diagnosis: "cloudflare-asn-block-1005", recordCount: 0 };
  }
  if (httpStatus === 403) {
    return { httpStatus, diagnosis: "http-403-not-classified", recordCount: 0 };
  }
  if (httpStatus === 429 || /error code:\s*1015|error\s*1015/i.test(text)) {
    return { httpStatus, diagnosis: "http-429-rate-limited", recordCount: 0 };
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { httpStatus, diagnosis: "http-error", recordCount: 0 };
  }
  if (text.trim() === "-1" || !text.trim()) {
    return { httpStatus, diagnosis: "empty-catalogue-response", recordCount: 0 };
  }

  const sections = text.split("#");
  const records = [];
  for (const item of (sections[0] || "").split("|")) {
    if (!item) continue;
    const fields = parsePairs(item);
    const id = String(fields[1] ?? "");
    if (!/^\d{1,12}$/.test(id)) continue;
    records.push({ id, name: String(fields[2] ?? "").slice(0, 100) });
  }

  const pageInfo = (sections[3] || "").split(":").map((value) => Number.parseInt(value, 10));
  const pageInfoValid = pageInfo.length >= 3 &&
    pageInfo.slice(0, 3).every((value) => Number.isFinite(value) && value >= 0);
  const verified = records.length > 0 && pageInfoValid;

  return {
    httpStatus,
    diagnosis: verified ? "catalogue-access-verified" : "catalogue-response-unverified",
    recordCount: records.length,
    sample: records.slice(0, 3),
    ...(pageInfoValid ? {
      reportedTotal: pageInfo[0],
      offset: pageInfo[1],
      pageSize: pageInfo[2]
    } : {}),
    responseBytes: Buffer.byteLength(text),
    ...(!verified ? { responsePrefix: text.slice(0, 120).replace(/[^\x20-\x7E]/g, "?") } : {})
  };
}

async function postForm(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "User-Agent": "",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body,
    redirect: "follow",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  return { status: response.status, text: await response.text(), finalUrl: response.url };
}

async function runDownloadProbe() {
  const body = new URLSearchParams({
    levelID: LEVEL_ID,
    secret: COMMON_SECRET,
    binaryVersion: "51"
  });

  try {
    const response = await postForm(DOWNLOAD_URL, body);
    return {
      ...inspectDownload(response.text, response.status),
      finalUrl: response.finalUrl
    };
  } catch (error) {
    return {
      diagnosis: "network-or-runtime-error",
      error: String(error).slice(0, 240),
      cause: String(error?.cause?.code || error?.cause?.message || "").slice(0, 160)
    };
  }
}

async function runCatalogueProbe() {
  const body = new URLSearchParams({
    secret: COMMON_SECRET,
    gameVersion: "22",
    binaryVersion: "51",
    gdw: "0",
    type: "4",
    diff: "-",
    len: "-",
    page: "0",
    total: "0",
    str: ""
  });

  try {
    const response = await postForm(CATALOGUE_URL, body);
    return {
      ...inspectCatalogue(response.text, response.status),
      finalUrl: response.finalUrl,
      sort: "recent",
      page: 0
    };
  } catch (error) {
    return {
      diagnosis: "network-or-runtime-error",
      error: String(error).slice(0, 240),
      cause: String(error?.cause?.code || error?.cause?.message || "").slice(0, 160)
    };
  }
}

let lastProbe = null;
let probeInProgress = false;

async function runProbe() {
  if (probeInProgress) return;
  probeInProgress = true;
  const startedAt = new Date();
  const startMs = Date.now();

  try {
    console.log("GDLA_PROBE_START " + JSON.stringify({
      levelId: LEVEL_ID,
      readOnly: true,
      destination: "Boomlings official endpoints"
    }));

    const download = await runDownloadProbe();

    // Keep requests comfortably separated; this is a low-frequency diagnostic,
    // not a catalogue crawler or level-acquisition loop.
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const catalogue = await runCatalogueProbe();

    const downloadOk = download.diagnosis === "playable-level-data-verified";
    const catalogueOk = catalogue.diagnosis === "catalogue-access-verified";
    lastProbe = {
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - startMs,
      overall: downloadOk && catalogueOk ? "both-endpoints-verified"
        : downloadOk || catalogueOk ? "partial-success" : "upstream-check-failed",
      download,
      catalogue
    };
    console.log("GDLA_PROBE_RESULT " + JSON.stringify(lastProbe));
  } catch (error) {
    lastProbe = {
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      overall: "probe-runtime-error",
      error: String(error).slice(0, 300)
    };
    console.error("GDLA_PROBE_RESULT " + JSON.stringify(lastProbe));
  } finally {
    probeInProgress = false;
  }
}

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  response.end(body);
}

const server = createServer((request, response) => {
  const url = new URL(request.url || "/", "http://localhost");

  if (request.method !== "GET") {
    sendJson(response, 405, { error: "Method not allowed. Use GET." });
    return;
  }

  if (url.pathname === "/health") {
    sendJson(response, 200, {
      ok: true,
      service: "gdla-railway-network-probe",
      uptimeSeconds: Math.floor(process.uptime())
    });
    return;
  }

  if (url.pathname === "/status") {
    sendJson(response, 200, {
      service: "gdla-railway-network-probe",
      probeIntervalMinutes: PROBE_INTERVAL_MS / 60_000,
      probeInProgress,
      lastProbe
    });
    return;
  }

  if (url.pathname === "/") {
    sendJson(response, 200, {
      service: "gdla-railway-network-probe",
      purpose: "Read-only Boomlings connectivity and response-validation test.",
      endpoints: { health: "/health", status: "/status" },
      note: "No Supabase writes, no Internet Archive uploads, and no player credentials."
    });
    return;
  }

  sendJson(response, 404, { error: "Not found. Available routes: /, /health, /status." });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("GDLA_PROBE_SERVER_LISTENING " + JSON.stringify({ port: PORT }));
  void runProbe();

  const interval = setInterval(() => {
    void runProbe();
  }, PROBE_INTERVAL_MS);
  interval.unref();
});

function shutdown(signal) {
  console.log("GDLA_PROBE_SHUTDOWN " + signal);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
