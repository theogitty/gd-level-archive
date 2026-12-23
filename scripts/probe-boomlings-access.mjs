// Read-only test of the official Geometry Dash level-download endpoint.
// This sends exactly one request, does not submit player credentials, and
// deliberately omits inc=1 so it does not request a download-count increment.
import { createHash } from "node:crypto";
import { gunzipSync, inflateSync, inflateRawSync, gzipSync } from "node:zlib";

const ENDPOINT = "https://www.boomlings.com/database/downloadGJLevel22.php";
const COMMON_SECRET = ["Wmfd", "2893gb7"].join("");
const HASH_SALT = "xI25fpAapCQg";
const DEFAULT_LEVEL_ID = "128";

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
        // Preserve delimiters embedded in a value (for example a description).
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

function decodeLevelString(value) {
  if (typeof value !== "string" || value.length < 10) {
    return { available: false, encodedLength: value?.length ?? 0, decodedLength: 0, encoding: "missing" };
  }

  // Some older exports store the level string directly instead of compressed Base64.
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
        const decoded = decode(bytes, { maxOutputLength: 128 * 1024 * 1024 }).toString("utf8");
        if (decoded.length > 10 && decoded.includes(";")) {
          return { available: true, encodedLength: value.length, decodedLength: decoded.length, encoding };
        }
      } catch {
        // Try the next supported compression format.
      }
    }
  } catch {
    // Report this as an unrecognized level string below.
  }

  return { available: false, encodedLength: value.length, decodedLength: 0, encoding: "unrecognized" };
}

function inspectResponse(text, httpStatus, requestedId) {
  const segments = text.split("#");
  const levelSection = segments[0] ?? "";
  const hash1 = segments[1] ?? "";
  const hash2 = segments[2] ?? "";
  const level = levelSection ? parsePairs(levelSection) : {};
  const reportedId = level[1] == null ? null : String(level[1]);
  const encodedLevelString = typeof level[4] === "string" ? level[4] : "";
  const decoded = decodeLevelString(encodedLevelString);
  const hash1Present = /^[a-f0-9]{40}$/i.test(hash1);
  const hash1Matches = hash1Present && Boolean(encodedLevelString) && makeDownloadHash1(encodedLevelString) === hash1.toLowerCase();
  const idMatches = reportedId === requestedId;
  const isCloudflare1005 = /error code:\s*1005|error\s*1005/i.test(text);
  const isLevelRecord = /^\s*1:/.test(levelSection);
  const isRejected = /^\s*-1(?:\s|$)/.test(text);

  let diagnosis = "unexpected-response";
  if (httpStatus === 403 && isCloudflare1005) diagnosis = "cloudflare-asn-block-1005";
  else if (httpStatus === 403) diagnosis = "http-403-not-classified";
  else if (isRejected) diagnosis = "game-server-returned-minus-one";
  else if (httpStatus >= 200 && httpStatus < 300 && isLevelRecord && idMatches && decoded.available && hash1Matches) {
    diagnosis = "playable-level-data-verified";
  } else if (httpStatus >= 200 && httpStatus < 300 && isLevelRecord) {
    diagnosis = "level-record-returned-but-validation-incomplete";
  }

  return {
    requestedLevelId: requestedId,
    httpStatus,
    diagnosis,
    responseMarker: isRejected ? "-1" : isLevelRecord ? "level-record" : "other",
    reportedLevelId: reportedId,
    requestedIdMatches: idMatches,
    playableData: decoded,
    hash1Present,
    hash1Matches,
    hash2Present: /^[a-f0-9]{40}$/i.test(hash2),
    downloadCountIncrementRequested: false,
    responseBytes: Buffer.byteLength(text),
    ...(diagnosis === "cloudflare-asn-block-1005" || diagnosis === "http-403-not-classified" || diagnosis === "unexpected-response"
      ? { responsePrefix: text.slice(0, 120).replace(/[^\x20-\x7E]/g, "?") }
      : {})
  };
}

function buildDownloadBody(requestedId) {
  return new URLSearchParams({
    levelID: requestedId,
    secret: COMMON_SECRET,
    gameVersion: "22",
    binaryVersion: "51",
    dvs: "3",
  });
}

function selfTest() {
  const expectedId = "128";
  const body = buildDownloadBody(expectedId);
  if (body.get("levelID") !== expectedId || body.get("gameVersion") !== "22" ||
      body.get("binaryVersion") !== "51" || body.get("dvs") !== "3" ||
      body.has("inc") || body.has("accountID") || body.has("gjp2")) {
    throw new Error("Self-test failed: verified client request fields or read-only safety boundaries.");
  }
  const plainLevel = "1,1,2,2;3,3,4,4;";
  const encoded = gzipSync(Buffer.from(plainLevel, "utf8")).toString("base64url");
  const levelObject = "1:" + expectedId + ":2:Probe level:3::4:" + encoded + ":5:1:6:12345:18:0:19:0:27:0:38:0:41:0";
  const hash1 = makeDownloadHash1(encoded);
  const syntheticResponse = levelObject + "#" + hash1 + "#" + "a".repeat(40) + "####";
  const result = inspectResponse(syntheticResponse, 200, expectedId);

  if (result.diagnosis !== "playable-level-data-verified") {
    throw new Error("Self-test failed: " + JSON.stringify(result));
  }
  if (parsePairs("1:128:2:Example:3:a:b:4:test")[3] !== "a:b") {
    throw new Error("Self-test failed: colon-containing values were not preserved.");
  }
  console.log("SELF-TEST PASSED: response parsing, compressed level-string decoding, ID matching and hash1 verification.");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--self-test")) {
    selfTest();
    return;
  }

  if (args.length > 1) {
    throw new Error("Usage: node scripts/probe-boomlings-access.mjs [levelID] | --self-test");
  }

  const requestedId = args[0] ?? DEFAULT_LEVEL_ID;
  if (!/^\d{1,12}$/.test(requestedId) || requestedId === "0") {
    throw new Error("Level ID must be a positive numeric Geometry Dash level ID.");
  }

  const body = buildDownloadBody(requestedId);

  console.log("Sending one read-only request for level " + requestedId + " to the official endpoint.");
  console.log("No account credentials are used; inc=1 is omitted; no data is saved or uploaded.");
  console.log("Request format: HTTPS, application/x-www-form-urlencoded, empty User-Agent, gameVersion=22, binaryVersion=51, dvs=3 (Windows).");

  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "User-Agent": "",
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body,
      redirect: "follow",
      signal: AbortSignal.timeout(25000)
    });
    const text = await response.text();
    const result = inspectResponse(text, response.status, requestedId);
    result.finalUrl = response.url;
    console.log("RESULT " + JSON.stringify(result));

    if (result.diagnosis === "playable-level-data-verified") {
      console.log("NEXT: this network can retrieve playable level data. The acquisition worker can be built around this request format.");
    } else if (result.diagnosis === "cloudflare-asn-block-1005") {
      console.log("NEXT: this network's ASN is blocked by Cloudflare. Do not retry with header or protocol variations; test a different permitted connection or use an explicitly authorized relay.");
    } else if (result.diagnosis === "game-server-returned-minus-one") {
      console.log("NEXT: the endpoint was reached, but this level was not returned. Try one known-public level ID before drawing a conclusion about network access.");
    } else {
      console.log("NEXT: share the RESULT line. It distinguishes a network block from a level-specific or response-format problem.");
    }
  } catch (error) {
    console.log("RESULT " + JSON.stringify({
      requestedLevelId: requestedId,
      diagnosis: "network-or-runtime-error",
      error: String(error).slice(0, 240),
      cause: String(error?.cause?.code || error?.cause?.message || "").slice(0, 160)
    }));
  }
}

await main();
