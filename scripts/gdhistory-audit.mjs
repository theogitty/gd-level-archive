// Read-only GDHistory coverage audit for the live pending queue.
// It only queries Supabase, GDHistory's published search API, the public-record
// endpoint for IDs already found in that search index, and one public GDLVL file.
// It never writes to Supabase, Boomlings, GD Proxy, or Internet Archive.
import { createHash } from "node:crypto";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

const supabaseUrl = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const historyBase = "https://history.geometrydash.eu";
const delayMs = 1100;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

if (!supabaseUrl || !supabaseKey) {
  throw new Error("Missing SUPABASE_URL or SUPABASE_SECRET_KEY repository secret.");
}

async function fetchPending() {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const url = new URL(supabaseUrl + "/rest/v1/levels");
    url.searchParams.set("select", "level_id,title,likes,metadata_json");
    url.searchParams.set("status", "eq.pending");
    url.searchParams.set("order", "level_id.asc");
    const response = await fetch(url, {
      headers: {
        apikey: supabaseKey,
        authorization: "Bearer " + supabaseKey,
        "range-unit": "items",
        range: offset + "-" + (offset + 999)
      }
    });
    const body = await response.text();
    if (!response.ok) throw new Error("Supabase read failed (HTTP " + response.status + "): " + body.slice(0, 250));
    const page = body ? JSON.parse(body) : [];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

async function fetchHistorySearch(ids) {
  const url = new URL(historyBase + "/api/v1/search/level/advanced/");
  url.searchParams.set("limit", "1000");
  url.searchParams.set("filter", "online_id IN [" + ids.join(",") + "] AND cache_level_string_available = true");
  const response = await fetch(url, {
    headers: { "user-agent": "GD-Level-Archive read-only public-index audit" }
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error("GDHistory search failed (HTTP " + response.status + "): " + body.slice(0, 250));
  }
  const data = body ? JSON.parse(body) : {};
  if (!Array.isArray(data.hits)) {
    throw new Error("GDHistory search returned an unexpected response shape.");
  }
  return data.hits;
}

async function fetchPublicRecord(id) {
  const url = historyBase + "/api/v1/level/" + encodeURIComponent(id) + "/record/";
  const response = await fetch(url, {
    headers: { "user-agent": "GD-Level-Archive read-only public-index audit" }
  });
  const body = await response.text();
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error("GDHistory public-record lookup for " + id + " failed (HTTP " + response.status + "): " + body.slice(0, 200));
  }
  const record = body ? JSON.parse(body) : null;
  if (!record || record.success === false) return null;
  return record;
}

async function downloadAndVerify(id, recordId) {
  const url = historyBase + "/level/" + encodeURIComponent(id) + "/" +
    encodeURIComponent(recordId) + "/download/gdlvl/";
  const response = await fetch(url, {
    headers: { "user-agent": "GD-Level-Archive read-only public-file verification" }
  });
  const content = await response.text();
  if (!response.ok) {
    throw new Error("GDHistory GDLVL download for " + id + " failed (HTTP " + response.status + "): " + content.slice(0, 200));
  }
  const encoded = content.trim().replace(/\s+/g, "");
  if (!/^[A-Za-z0-9_+=/-]+$/.test(encoded)) {
    throw new Error("GDHistory returned an unexpected GDLVL body for " + id + ".");
  }
  const compressed = Buffer.from(encoded.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (compressed[0] !== 0x1f || compressed[1] !== 0x8b) {
    throw new Error("The downloaded GDLVL for " + id + " is not a gzip-wrapped payload.");
  }
  const plist = gunzipSync(compressed).toString("utf8");
  if (!plist.includes("<plist") || !plist.includes("<d>") || !plist.includes("</d>")) {
    throw new Error("The GDLVL for " + id + " did not decompress to the expected Geometry Dash plist.");
  }
  return { encoded, plist, bytes: Buffer.byteLength(encoded), sha256: createHash("sha256").update(encoded).digest("hex") };
}

const pending = await fetchPending();
const pendingById = new Map(pending.map(row => [String(row.level_id), row]));
const ids = [...pendingById.keys()];
console.log("Live pending queue contains " + ids.length + " unique level IDs.");

const indexHits = new Map();
for (let offset = 0; offset < ids.length; offset += 40) {
  const batch = ids.slice(offset, offset + 40);
  const hits = await fetchHistorySearch(batch);
  for (const hit of hits) {
    const id = String(hit.online_id ?? "");
    if (pendingById.has(id) && hit.cache_level_string_available === true) {
      indexHits.set(id, hit);
    }
  }
  console.log("Search-index batches: " + Math.min(offset + batch.length, ids.length) + "/" + ids.length +
    "; potential cached strings: " + indexHits.size + ".");
  if (offset + 40 < ids.length) await sleep(delayMs);
}

const publicRecords = [];
let checked = 0;
for (const id of indexHits.keys()) {
  await sleep(delayMs);
  const record = await fetchPublicRecord(id);
  checked++;
  if (!record) {
    console.log("Public record unavailable for indexed level " + id + " (" + checked + "/" + indexHits.size + ").");
    continue;
  }
  const hasString = record.level_string_available === true;
  publicRecords.push({
    id,
    recordId: record.id ?? record.record_id ?? null,
    title: record.level_name || record.cache_level_name || pendingById.get(id)?.title || null,
    creator: record.username || record.cache_username || null,
    realDate: record.real_date || null,
    levelStringAvailable: hasString,
    queueLikes: Number(pendingById.get(id)?.likes || 0)
  });
  console.log("Public record " + id + ": level string " + (hasString ? "available" : "not on this record") +
    " (" + checked + "/" + indexHits.size + ").");
}

const downloadable = publicRecords
  .filter(record => record.levelStringAvailable && record.recordId !== null)
  .sort((a, b) => b.queueLikes - a.queueLikes);

let probe = null;
let probeFile = null;
if (downloadable.length) {
  const candidate = downloadable[0];
  const verified = await downloadAndVerify(candidate.id, candidate.recordId);
  await mkdir("migration", { recursive: true });
  probeFile = "migration/gdhistory-probe-" + candidate.id + ".gdlvl";
  await writeFile(probeFile, verified.encoded, "utf8");
  probe = {
    id: candidate.id,
    recordId: candidate.recordId,
    title: candidate.title,
    creator: candidate.creator,
    encodedBytes: verified.bytes,
    sha256: verified.sha256,
    gzipAndPlistValid: true,
    localFile: probeFile
  };
  console.log("Verified one public GDLVL file: " + candidate.id + " (" + verified.bytes + " encoded bytes).");
} else {
  console.log("No public record with a downloadable level string was found in the pending queue.");
}

const report = {
  generatedAt: new Date().toISOString(),
  source: "GDHistory published search API and public-record/download routes",
  scope: "Supabase rows currently marked pending",
  pendingCount: ids.length,
  searchIndexWithCachedStringCount: indexHits.size,
  publicRecordCount: publicRecords.length,
  publicRecordWithLevelStringCount: publicRecords.filter(record => record.levelStringAvailable).length,
  oneGdlvlFileVerified: Boolean(probe),
  probe,
  records: publicRecords
};
await mkdir("migration", { recursive: true });
await writeFile("migration/gdhistory-coverage.json", JSON.stringify(report, null, 2) + "\n", "utf8");

const summary = [
  "# GDHistory read-only coverage audit",
  "",
  "- Pending queue IDs: **" + report.pendingCount + "**",
  "- Search-index entries reporting a cached level string: **" + report.searchIndexWithCachedStringCount + "**",
  "- Public records returned: **" + report.publicRecordCount + "**",
  "- Public records with a level string: **" + report.publicRecordWithLevelStringCount + "**",
  "- One public GDLVL payload downloaded and gzip/plist-validated: **" + (probe ? "Yes" : "No") + "**",
  "",
  "This job did not write to Supabase or Internet Archive and did not query Boomlings or GD Proxy."
];
if (probe) summary.push("", "- Test level: **" + probe.id + "** — " + (probe.title || "untitled"), "- Encoded bytes: **" + probe.encodedBytes + "**", "- SHA-256: " + probe.sha256);
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
}
console.log(summary.join("\n"));
