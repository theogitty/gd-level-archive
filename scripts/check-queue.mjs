// Read-only queue audit. Never selects the large playable level_data field.
// This pass also verifies status changes made by the current uploader batch.
// Audit refresh after the one-time gzipSync uploader batch progressed.
// This revision verifies the post-bulk-import pending queue without downloading blobs.
const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error("Missing SUPABASE_URL or Supabase key.");

const headers = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  accept: "application/json",
};

async function read(path, options = {}) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(base + "/rest/v1/" + path, {
        ...options,
        headers: { ...headers, ...(options.headers || {}) },
        signal: AbortSignal.timeout(45000),
      });
      const body = await response.text();
      if (!response.ok) throw new Error("Supabase REST HTTP " + response.status + ": " + body.slice(0, 300));
      return body ? JSON.parse(body) : null;
    } catch (error) {
      lastError = error;
      if (attempt === 3) break;
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function readAll(path, pageSize = 1000) {
  const result = [];
  for (let offset = 0; offset < 10000; offset += pageSize) {
    const separator = path.includes("?") ? "&" : "?";
    const page = await read(path + separator + new URLSearchParams({
      limit: String(pageSize),
      offset: String(offset),
    }));
    if (!Array.isArray(page)) throw new Error("Unexpected paginated Supabase response.");
    result.push(...page);
    if (page.length < pageSize) return result;
  }
  throw new Error("Queue audit reached the 10,000-row safety ceiling.");
}

const pendingParams = new URLSearchParams({
  select: "level_id,title,metadata_json,last_error,last_checked_at",
  status: "eq.pending",
  order: "level_id.asc",
});
const readyParams = new URLSearchParams({
  select: "level_id,title,metadata_json",
  status: "eq.pending",
  level_data: "not.is.null",
  order: "level_id.asc",
});
const rows = await readAll("levels?" + pendingParams);
const ready = await readAll("levels?" + readyParams);
const readyIds = new Set(ready.map((row) => String(row.level_id)));
const missing = rows.filter((row) => !readyIds.has(String(row.level_id)));
const importedSources = {};
for (const row of ready) {
  const metadata = row.metadata_json && typeof row.metadata_json === "object" ? row.metadata_json : {};
  const source = String(metadata.dataSource || metadata.importSource || "other");
  importedSources[source] = (importedSources[source] || 0) + 1;
}
const blockers = {};
for (const row of missing) {
  const message = String(row.last_error || "").trim();
  const category = !message
    ? "No playable level string has been imported yet"
    : /403|forbidden|cloudflare|1005/i.test(message)
      ? "Upstream Geometry Dash request blocked (403/Cloudflare)"
      : /rate.?limit|429|too many requests/i.test(message)
        ? "Upstream rate limit"
        : /download|level.?data|payload|playable/i.test(message)
          ? "Playable-level download or validation failed"
          : "Other recorded error: " + message.slice(0, 140);
  blockers[category] = (blockers[category] || 0) + 1;
}
console.log("Read-only queue audit passed: " + rows.length + " pending rows; " + ready.length +
  " have imported full level data; " + missing.length +
  " still need a permitted online source or local import.");
console.log("Imported data sources:", JSON.stringify(importedSources));
console.log("Missing playable-data blocker categories:", JSON.stringify(blockers));
console.log("Pending IDs with no playable data (first 100):", missing.slice(0, 100).map((row) =>
  String(row.level_id) + " " + String(row.title || "") +
  (row.last_error ? " [" + String(row.last_error).slice(0, 120) + "]" : "")
).join(" | "));
console.log("Ready level IDs:", ready.map((row) => String(row.level_id) + " " + String(row.title || "")).join(" | "));

const uploadedParams = new URLSearchParams({
  select: "level_id,title,archived_at,archive_identifier,archive_url",
  status: "eq.uploaded",
  order: "archived_at.desc.nullslast,level_id.asc",
});
const uploaded = await readAll("levels?" + uploadedParams);
console.log("Uploaded/archive-confirmed rows:", uploaded.length);
console.log("Uploaded IDs:", uploaded.map((row) =>
  String(row.level_id) + " " + String(row.title || "") + " " +
  String(row.archive_url || "")
).join(" | "));

const uploadedWithData = await readAll("levels?" + new URLSearchParams({
  select: "level_id",
  status: "eq.uploaded",
  level_data: "not.is.null",
}));
const uploadedWithoutData = await readAll("levels?" + new URLSearchParams({
  select: "level_id",
  status: "eq.uploaded",
  level_data: "is.null",
}));
console.log("Uploaded rows retaining canonical playable data:", uploadedWithData.length);
console.log("Uploaded rows without a canonical Supabase payload:", uploadedWithoutData.length);
if (uploadedWithoutData.length) {
  console.log("Uploaded IDs missing their Supabase source payload:", uploadedWithoutData.map((row) => String(row.level_id)).join(", "));
}
// Trigger a final post-restoration integrity audit; this file is read-only.
