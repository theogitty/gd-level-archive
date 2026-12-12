// Restore only the seven known archive-confirmed GDLA payloads cleared by the
// previous uploader. This is additive: it changes only levels.level_data where
// the row is still uploaded and the payload is still NULL.
import { gunzipSync, inflateSync } from "node:zlib";

const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error("Missing SUPABASE_URL or Supabase key.");
if (process.env.RESTORE_ARCHIVED_PAYLOADS !== "YES") {
  throw new Error("RESTORE_ARCHIVED_PAYLOADS must be YES before any restoration is allowed.");
}

const TARGET_IDS = Object.freeze([
  "55089784",
  "2842129",
  "28420508",
  "14880818",
  "4727649",
  "11402965",
  "77240636",
]);

const headers = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  accept: "application/json",
  "content-type": "application/json",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function decodeBase64Url(value) {
  const clean = String(value || "").replace(/\\s/g, "");
  if (!/^[A-Za-z0-9_+/=-]+$/.test(clean)) throw new Error("Invalid base64/base64url data.");
  const normalized = clean.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(normalized, "base64");
}

function readPlistValue(xml, keyName) {
  const key = keyName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp("<key>" + key + "</key>\\s*<(integer|string)>([\\s\\S]*?)</\\\\1>");
  const match = xml.match(pattern);
  if (!match) throw new Error("The .gdlvl plist is missing " + keyName + ".");
  return match[2].trim();
}

function decodeLevelString(encoded) {
  const value = String(encoded || "").trim();
  if (value.startsWith("kS")) return value;
  const bytes = decodeBase64Url(value);
  if (value.startsWith("H4")) return gunzipSync(bytes).toString("utf8");
  if (value.startsWith("eJ")) return inflateSync(bytes).toString("utf8");
  throw new Error("Unsupported k4 level-string encoding.");
}

function decodeGdlvl(encodedFile, expectedId) {
  const outer = String(encodedFile || "").trim();
  if (!outer || outer.length > 10_000_000) throw new Error("The archived .gdlvl file is empty or too large.");
  const xml = gunzipSync(decodeBase64Url(outer)).toString("utf8");
  if (!xml.includes("<plist") || !xml.includes("</plist>")) throw new Error("The archived file does not contain a plist.");
  const embeddedId = readPlistValue(xml, "k1");
  if (!/^[0-9]{1,12}$/.test(embeddedId) || embeddedId !== expectedId) {
    throw new Error("Embedded level ID " + embeddedId + " does not match expected ID " + expectedId + ".");
  }
  const k4 = readPlistValue(xml, "k4");
  const levelData = decodeLevelString(k4);
  if (
    levelData.length < 20 ||
    levelData.length > 7_000_000 ||
    !levelData.includes(";") ||
    !levelData.includes(",")
  ) {
    throw new Error("Decoded playable data failed basic format/size validation for level " + expectedId + ".");
  }
  return levelData;
}

// Exercise the same encoder/decoder path on a synthetic, non-production fixture
// before any external read or database write.
function selfTest() {
  const sample = "1,2;3,4;5,6;";
  const k4 = inflateSync(Buffer.from(sample, "utf8")); // replaced below with a deflate fixture
  const compressed = Buffer.from(sample, "utf8");
  const { deflateSync } = awaitlessZlib();
  const encodedK4 = deflateSync(compressed).toString("base64").replace(/\\+/g, "-").replace(/\\//g, "_");
  const plist = '<?xml version="1.0"?><plist version="1.0"><dict><key>k1</key><integer>123456</integer><key>k4</key><string>' + encodedK4 + "</string></dict></plist>";
  const encodedOuter = requireGzip(plist);
  const decoded = decodeGdlvl(encodedOuter, "123456");
  if (decoded !== sample) throw new Error("Synthetic .gdlvl restoration self-test failed.");
}
function awaitlessZlib() {
  return { deflateSync: (awaitlessZlib.deflateSync) };
}
function requireGzip(plist) {
  return (awaitlessZlib.gzipSync)(Buffer.from(plist, "utf8")).toString("base64").replace(/\\+/g, "-").replace(/\\//g, "_");
}
