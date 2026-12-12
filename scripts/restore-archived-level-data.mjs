// Restore only the seven known archive-confirmed GDLA payloads cleared by the
// previous uploader. This is additive: it changes only levels.level_data where
// the row is still uploaded and the payload is still NULL.
import { deflateSync, gunzipSync, gzipSync, inflateSync } from "node:zlib";

const base = process.env.SUPABASE_URL || "";
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const selfTestOnly = process.argv.includes("--self-test");
if (!selfTestOnly && (!base || !key)) throw new Error("Missing SUPABASE_URL or Supabase key.");
if (!selfTestOnly && process.env.RESTORE_ARCHIVED_PAYLOADS !== "YES") {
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
  const clean = String(value || "").replace(/\s/g, "");
  if (!/^[A-Za-z0-9_+/=-]+$/.test(clean)) throw new Error("Invalid base64/base64url data.");
  return Buffer.from(clean.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function readPlistInteger(xml, keyName) {
  const key = keyName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = xml.match(new RegExp("<key>" + key + "</key>\\s*<integer>([0-9]+)</integer>"));
  if (!match) throw new Error("The .gdlvl plist is missing integer " + keyName + ".");
  return match[1];
}

function readPlistString(xml, keyName) {
  const key = keyName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = xml.match(new RegExp("<key>" + key + "</key>\\s*<string>([^<]*)</string>"));
  if (!match) throw new Error("The .gdlvl plist is missing string " + keyName + ".");
  return match[1].trim();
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
  const embeddedId = readPlistInteger(xml, "k1");
  if (!/^[0-9]{1,12}$/.test(embeddedId) || embeddedId !== expectedId) {
    throw new Error("Embedded level ID " + embeddedId + " does not match expected ID " + expectedId + ".");
  }
  const k4 = readPlistString(xml, "k4");
  const levelData = decodeLevelString(k4);
  if (
    levelData.length < 20 ||
    // Some historical levels exceed the browser importer's 7 MB guard. This
    // restore path permits up to 20 MB, while remaining bounded.
    levelData.length > 20_000_000 ||
    !levelData.includes(";") ||
    !levelData.includes(",")
  ) {
    throw new Error(
      "Decoded playable data failed validation for level " + expectedId +
      " (length=" + levelData.length +
      ", semicolon=" + levelData.includes(";") +
      ", comma=" + levelData.includes(",") +
      ", k4Prefix=" + k4.slice(0, 24) +
      ", decodedPrefix=" + JSON.stringify(levelData.slice(0, 48)) + ")."
    );
  }
  return levelData;
}

// Exercise the same encoder/decoder path on a synthetic, non-production fixture
// before any external read or database write.
function selfTest() {
  const sample = "1,2;3,4;5,6;7,8;9,10;11,12;13,14;";
  const encodedK4 = deflateSync(Buffer.from(sample, "utf8"))
    .toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
  const plist = '<?xml version="1.0"?><plist version="1.0"><dict><key>k1</key><integer>123456</integer><key>k4</key><string>' +
    encodedK4 + "</string></dict></plist>";
  const encodedOuter = gzipSync(Buffer.from(plist, "utf8"))
    .toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
  const decoded = decodeGdlvl(encodedOuter, "123456");
  if (decoded !== sample) throw new Error("Synthetic .gdlvl restoration self-test failed.");
}
selfTest();
console.log("Synthetic .gdlvl restoration self-test passed.");
if (selfTestOnly) process.exit(0);

async function request(url, options = {}, attempts = 4) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(url, {
        ...options,
        signal: options.signal || AbortSignal.timeout(20000),
      });
      if (response.ok) return response;
      const body = await response.text();
      const error = new Error("HTTP " + response.status + ": " + body.slice(0, 250));
      if (![408, 425, 429].includes(response.status) && response.status < 500) error.permanent = true;
      throw error;
    } catch (error) {
      if (error?.permanent || attempt === attempts - 1) throw error;
      lastError = error;
    }
    if (attempt < attempts - 1) await sleep(1000 * (attempt + 1));
  }
  throw lastError || new Error("Request failed.");
}

async function supabaseRead(path) {
  const response = await request(base + "/rest/v1/" + path, { headers });
  return response.json();
}

async function findArchiveFile(identifier, id) {
  const response = await request("https://archive.org/metadata/" + encodeURIComponent(identifier), {
    headers: { accept: "application/json" },
  });
  const metadata = await response.json();
  if (!metadata || !Array.isArray(metadata.files)) {
    throw new Error("Archive.org did not return a verifiable files list for " + identifier + ".");
  }
  if (metadata.is_dark === true || Number(metadata.is_dark) === 1) {
    throw new Error("Archive.org item is dark/restricted: " + identifier + ".");
  }
  const suffix = "-" + id + ".gdlvl";
  const file = metadata.files.find((entry) =>
    entry && typeof entry.name === "string" &&
    (entry.name.endsWith(suffix) || entry.name === id + ".gdlvl")
  );
  if (!file) throw new Error("No matching .gdlvl file found in " + identifier + ".");
  return file.name;
}

async function restoreOne(row) {
  const id = String(row.level_id);
  const identifier = "gd-level-archive-" + id;
  if (row.status !== "uploaded" || row.archive_identifier !== identifier) {
    throw new Error("Supabase row is not the expected archive-confirmed item; refusing to modify it.");
  }
  if (typeof row.level_data === "string" && row.level_data.length > 0) {
    console.log("SKIP " + id + ": canonical level_data already exists.");
    return "already-present";
  }
  if (row.level_data !== null) throw new Error("Unexpected level_data value for " + id + "; refusing to overwrite.");

  const filename = await findArchiveFile(identifier, id);
  const url = "https://archive.org/download/" + encodeURIComponent(identifier) + "/" + encodeURIComponent(filename);
  const fileResponse = await request(url, {
    headers: { accept: "text/plain, application/octet-stream" },
  });
  const encodedFile = await fileResponse.text();
  const levelData = decodeGdlvl(encodedFile, id);

  const patchQuery = new URLSearchParams({
    level_id: "eq." + id,
    status: "eq.uploaded",
    archive_identifier: "eq." + identifier,
    level_data: "is.null",
  });
  const patchResponse = await request(base + "/rest/v1/levels?" + patchQuery, {
    method: "PATCH",
    headers: { ...headers, prefer: "return=representation" },
    body: JSON.stringify({ level_data: levelData }),
    signal: AbortSignal.timeout(20000),
  });
  const patched = await patchResponse.json();
  if (Array.isArray(patched) && patched.length === 1) {
    console.log("RESTORED " + id + ": " + levelData.length + " playable characters from " + filename + ".");
    return "restored";
  }

  // A concurrent owner restoration may have won the race. Accept only if the
  // row now contains exactly the same payload; never overwrite a different one.
  const currentRows = await supabaseRead("levels?" + new URLSearchParams({
    select: "level_data,status,archive_identifier",
    level_id: "eq." + id,
    limit: "1",
  }));
  const current = Array.isArray(currentRows) ? currentRows[0] : null;
  if (
    current?.status === "uploaded" &&
    current?.archive_identifier === identifier &&
    current?.level_data === levelData
  ) {
    console.log("ALREADY RESTORED " + id + ": another restoration wrote the same verified payload.");
    return "already-present";
  }
  throw new Error("Supabase did not confirm a single-row restoration for " + id + ".");
}

const idsQuery = new URLSearchParams({
  select: "level_id,status,archive_identifier,archive_url,level_data",
  level_id: "in.(" + TARGET_IDS.join(",") + ")",
  limit: "100",
});
const rows = await supabaseRead("levels?" + idsQuery);
const byId = new Map((rows || []).map((row) => [String(row.level_id), row]));
const missingRows = TARGET_IDS.filter((id) => !byId.has(id));
if (missingRows.length) throw new Error("Expected uploaded rows are missing from Supabase: " + missingRows.join(", "));

const counts = { restored: 0, alreadyPresent: 0, failed: 0 };
for (const id of TARGET_IDS) {
  const row = byId.get(id);
  try {
    const result = await restoreOne(row);
    if (result === "restored") counts.restored++;
    else counts.alreadyPresent++;
  } catch (error) {
    counts.failed++;
    console.error("FAILED " + id + ": " + String(error?.message || error));
  }
  await sleep(300);
}
console.log("RESTORE SUMMARY " + JSON.stringify(counts));
if (counts.failed > 0) process.exitCode = 1;
