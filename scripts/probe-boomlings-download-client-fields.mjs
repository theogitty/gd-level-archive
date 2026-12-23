// Read-only comparison probe for downloadGJLevel22.php using documented client fields.
// Checks the previously verified control ID 128 first, then supplied target IDs.
// Does not send account credentials or inc=1; makes no archive/database writes.
import { createHash } from "node:crypto";
import { gunzipSync, inflateSync, inflateRawSync } from "node:zlib";

const ENDPOINT = "https://www.boomlings.com/database/downloadGJLevel22.php";
const COMMON_SECRET = "Wmfd2893gb7";
const HASH_SALT = "xI25fpAapCQg";
const CONTROL_ID = "128";
const REQUEST_DELAY_MS = 3_000;

function parsePairs(section, separator = ":") {
  const result = {};
  let index = 0;
  let lastKey = null;
  for (const item of section.split(separator)) {
    if (index % 2 === 0) {
      const key = Number.parseInt(item, 10);
      if (Number.isFinite(key) && /^\\d+$/.test(item)) lastKey = key;
      else {
        index -= 1;
        if (lastKey !== null) result[lastKey] = String(result[lastKey] ?? "") + separator + item;
      }
    } else if (lastKey !== null) result[lastKey] = item;
    index += 1;
  }
  return result;
}

function makeHash1(encoded) {
  let material;
  if (encoded.length < 41) material = encoded + HASH_SALT;
  else {
    const sample = Array(40).fill("?");
    const stride = Math.floor(encoded.length / 40);
    for (let i = 0; i < 40; i += 1) sample[i] = encoded[i * stride];
    material = sample.join("") + HASH_SALT;
  }
  return createHash("sha1").update(material, "utf8").digest("hex");
}

function decodeLevelString(value) {
  if (typeof value !== "string" || value.length < 10) {
    return { available: false, encodedLength: value?.length ?? 0, decodedLength: 0, encoding: "missing" };
  }
  if (value.includes(";") && value.includes(",")) {
    return { available: true, encodedLength: value.length, decodedLength: value.length, encoding: "plain" };
  }
  let normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  normalized += "=".repeat((4 - (normalized.length % 4)) % 4);
  const bytes = Buffer.from(normalized, "base64");
  for (const [encoding, decode] of [["gzip", gunzipSync], ["zlib", inflateSync], ["raw-deflate", inflateRawSync]]) {
    try {
      const decoded = decode(bytes, { maxOutputLength: 128 * 1024 * 1024 }).toString("utf8");
      if (decoded.length > 10 && decoded.includes(";")) {
        return { available: true, encodedLength: value.length, decodedLength: decoded.length, encoding };
      }
    } catch {}
  }
  return { available: false, encodedLength: value.length, decodedLength: 0, encoding: "unrecognized" };
}

function buildBody(id) {
  return new URLSearchParams({
    levelID: id,
    secret: COMMON_SECRET,
    gameVersion: "22",
    binaryVersion: "51",
    dvs: "3"
  });
}

function inspect(text, status, requestedId) {
  const segments = text.split("#");
  const levelSection = segments[0] ?? "";
  const level = levelSection ? parsePairs(levelSection) : {};
  const reportedId = level[1] == null ? null : String(level[1]);
  const encoded = typeof level[4] === "string" ? level[4] : "";
  const decoded = decodeLevelString(encoded);
  const hash1 = String(segments[1] ?? "");
  const hash1Present = /^[a-f0-9]{40}$/i.test(hash1);
  const hash1Matches = hash1Present && Boolean(encoded) && makeHash1(encoded) === hash1.toLowerCase();
  const isMinusOne = /^\\s*-1(?:\\s|$)/.test(text);
  const isRecord = /^\\s*1:/.test(levelSection);
  let diagnosis = "unexpected-response";
  if (status === 403 && /error code:\\s*1005|error\\s*1005/i.test(text)) diagnosis = "cloudflare-asn-block-1005";
  else if (status === 403) diagnosis = "http-403-not-classified";
  else if (status === 429 || /error code:\\s*1015|error\\s*1015/i.test(text)) diagnosis = "rate-limited";
  else if (isMinusOne) diagnosis = "game-server-returned-minus-one";
  else if (status >= 200 && status < 300 && isRecord && reportedId === requestedId && decoded.available && hash1Matches) {
    diagnosis = "playable-level-data-verified";
  } else if (status >= 200 && status < 300 && isRecord) diagnosis = "level-record-returned-but-validation-incomplete";
  return {
    requestedLevelId: requestedId,
    httpStatus: status,
    diagnosis,
    reportedLevelId: reportedId,
    requestedIdMatches: reportedId === requestedId,
    playableData: decoded,
    hash1Present,
    hash1Matches,
    downloadCountIncrementRequested: false,
    responseBytes: Buffer.byteLength(text)
  };
}

function selfTest() {
  const body = buildBody("128");
  if (body.get("levelID") !== "128" || body.get("gameVersion") !== "22" ||
      body.get("binaryVersion") !== "51" || body.get("dvs") !== "3" ||
      body.has("inc") || body.has("accountID") || body.has("gjp2")) {
    throw new Error("Self-test failed: client-field request body or safety fields.");
  }
  const rejected = inspect("-1", 200, "128");
  if (rejected.diagnosis !== "game-server-returned-minus-one") {
    throw new Error("Self-test failed: -1 response classification.");
  }
  console.log("SELF-TEST PASSED: documented client fields, no account credentials/inc, and response classification.");
}

function parseIds(argv) {
  if (argv.includes("--self-test")) return [];
  const ids = [...new Set(argv.map((value) => value.trim()))];
  if (!ids.length || ids.length > 10 || ids.some((id) => !/^\\d{1,12}$/.test(id) || id === "0")) {
    throw new Error("Supply 1 to 10 numeric target IDs. Example: node scripts/probe-boomlings-download-client-fields.mjs 154466344");
  }
  return ids;
}

async function probe(id) {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "User-Agent": "", "Content-Type": "application/x-www-form-urlencoded" },
    body: buildBody(id),
    redirect: "follow",
    signal: AbortSignal.timeout(25_000)
  });
  const text = await response.text();
  return { ...inspect(text, response.status, id), finalUrl: response.url };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--self-test")) return selfTest();
  const ids = parseIds(argv);
  const checks = [CONTROL_ID, ...ids.filter((id) => id !== CONTROL_ID)];
  console.log("Read-only Boomlings download probe using documented client fields.");
  console.log("Fields: gameVersion=22, binaryVersion=51, dvs=3 (Windows).");
  console.log("No account credentials, inc=1, archive/database writes, or cooldown changes.");
  for (let index = 0; index < checks.length; index += 1) {
    const id = checks[index];
    try {
      console.log("RESULT " + JSON.stringify(await probe(id)));
    } catch (error) {
      console.log("RESULT " + JSON.stringify({
        requestedLevelId: id,
        diagnosis: "network-or-runtime-error",
        error: String(error).slice(0, 220),
        cause: String(error?.cause?.code || error?.cause?.message || "").slice(0, 120)
      }));
    }
    if (index + 1 < checks.length) await new Promise((resolve) => setTimeout(resolve, REQUEST_DELAY_MS));
  }
}

await main();
