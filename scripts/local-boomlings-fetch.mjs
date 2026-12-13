// Local, sequential Geometry Dash level acquisition worker.
// Run this only from a network that successfully passes probe-boomlings-access.mjs.
// The existing owner passphrase is requested interactively and is never logged or stored.
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { Buffer } from "node:buffer";

const BOOMLINGS_URL = "https://www.boomlings.com/database/downloadGJLevel22.php";
const COMMON_SECRET = "Wmfd2893gb7";
const HASH_SALT = "xI25fpAapCQg";
const ARCHIVE_API = "https://ripiqfcdurmdwgawgbva.supabase.co/functions/v1/archive-api";
const REQUEST_DELAY_MS = 5_000;
const QUEUE_PAGE_SIZE = 50;
const DEFAULT_MAX_LEVELS = 100;
const MAX_RAW_LEVEL_BYTES = 16 * 1024 * 1024;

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

async function promptHiddenSecret() {
  if (process.env.GDLA_ADMIN_TOKEN) return process.env.GDLA_ADMIN_TOKEN.trim();
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    throw new Error("Run this from a normal interactive terminal, or set GDLA_ADMIN_TOKEN in your local environment.");
  }

  return await new Promise((resolve, reject) => {
    const input = process.stdin;
    let value = "";
    process.stdout.write("Enter the existing GDLA owner passphrase (input hidden): ");
    input.setRawMode(true);
    input.resume();

    const finish = (error) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value.trim());
    };

    const onData = (chunk) => {
      for (const character of String(chunk)) {
        if (character === "\u0003") return finish(new Error("Cancelled."));
        if (character === "\r" || character === "\n") return finish(null);
        if (character === "\u007f" || character === "\b") value = value.slice(0, -1);
        else if (character >= " ") value += character;
      }
    };
    input.on("data", onData);
  });
}

async function apiRequest(path, token, options = {}) {
  const response = await fetch(ARCHIVE_API + path, {
    ...options,
    headers: {
      "x-archive-admin-token": token,
      accept: "application/json",
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers || {}),
    },
    signal: options.signal || AbortSignal.timeout(45_000),
  });
  const text = await response.text();
  let payload = {};
  try { payload = text ? JSON.parse(text) : {}; } catch { payload = { message: text.slice(0, 300) }; }
  if (!response.ok) {
    const error = new Error("Archive API HTTP " + response.status + ": " + String(payload.error || payload.message || "request failed"));
    error.status = response.status;
    throw error;
  }
  return payload;
}

async function getQueue(token) {
  return await apiRequest("/levels/acquisition-queue?limit=" + QUEUE_PAGE_SIZE, token);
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
    signal: AbortSignal.timeout(90_000),
  });
}

async function downloadLevel(id) {
  const body = new URLSearchParams({
    levelID: id,
    secret: COMMON_SECRET,
    binaryVersion: "51",
  });
  const response = await fetch(BOOMLINGS_URL, {
    method: "POST",
    headers: {
      "User-Agent": "",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  return { status: response.status, text };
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

async function processBatch(token, maxLevels, initialQueue) {
  let acquired = 0;
  let unavailable = 0;
  let errors = 0;
  let requests = 0;
  let stopReason = null;

  while (requests < maxLevels) {
    const queue = requests === 0 ? initialQueue : await getQueue(token);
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
      await markUnavailable(token, id, result.reason);
      unavailable++;
      console.log("UNAVAILABLE " + id + ": " + result.reason + " (skipped for the retry cooldown)");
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

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--self-test")) return selfTest();
  const maxLevels = parseMax(argv);
  const watch = argv.includes("--watch");
  const pollMinutes = parsePollMinutes(argv);
  const token = await promptHiddenSecret();
  if (!token) throw new Error("An owner passphrase is required.");

  console.log("Requests will be sequential, at least 5 seconds apart (about 12 per minute).");
  console.log("No player account credentials or download-count increment are used.");
  if (watch) {
    console.log("Continuous mode is enabled. The worker will poll for new missing-data rows every " +
      pollMinutes + " minute(s) when the queue is empty.");
    console.log("Keep this terminal open and the laptop awake while you want acquisition to continue.");
    console.log("Press Ctrl+C to stop.");
  }

  while (true) {
    const initial = await getQueue(token);
    if (!Array.isArray(initial.items)) throw new Error("Archive API did not return an acquisition queue.");
    if (!initial.items.length) {
      if (!watch) {
        console.log("No eligible pending levels currently need playable data.");
        return;
      }
      console.log("No eligible pending levels right now. Checking again in " + pollMinutes + " minute(s).");
      await new Promise((resolve) => setTimeout(resolve, pollMinutes * 60_000));
      continue;
    }

    console.log("Eligible missing-data levels:", initial.eligibleCount ?? initial.items.length);
    console.log("Maximum this batch:", maxLevels);
    const summary = await processBatch(token, maxLevels, initial);
    if (summary.stopReason) {
      console.error("Acquisition stopped: " + summary.stopReason);
      break;
    }
    if (!watch) break;
    if (summary.requests >= maxLevels) {
      console.log("Batch limit reached; checking for more eligible rows.");
      await new Promise((resolve) => setTimeout(resolve, 15_000));
    }
  }
}
await main();
