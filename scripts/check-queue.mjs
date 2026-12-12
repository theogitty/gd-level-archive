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

const rows = [];
const params = new URLSearchParams({
  select: "level_id,title,metadata_json",
  status: "eq.pending",
  limit: "1000",
});
const pending = await read("levels?" + params);
rows.push(...pending);
if (rows.length >= 1000) throw new Error("Queue reached audit pagination ceiling; add paging before continuing.");
const readyParams = new URLSearchParams({
  select: "level_id,title,metadata_json",
  status: "eq.pending",
  level_data: "not.is.null",
  limit: "1000",
});
const ready = await read("levels?" + readyParams);
const importedSources = {};
for (const row of ready) {
  const metadata = row.metadata_json && typeof row.metadata_json === "object" ? row.metadata_json : {};
  const source = String(metadata.dataSource || metadata.importSource || "other");
  importedSources[source] = (importedSources[source] || 0) + 1;
}
console.log("Read-only queue audit passed: " + rows.length + " pending rows; " + ready.length +
  " have imported full level data; " + (rows.length - ready.length) +
  " still need a permitted online source or local import.");
console.log("Imported data sources:", JSON.stringify(importedSources));
console.log("Ready level IDs:", ready.map((row) => String(row.level_id) + " " + String(row.title || "")).join(" | "));

const uploadedParams = new URLSearchParams({
  select: "level_id,title,archived_at,archive_identifier,archive_url",
  status: "eq.uploaded",
  order: "archived_at.desc.nullslast,level_id.asc",
  limit: "1000",
});
const uploaded = await read("levels?" + uploadedParams);
console.log("Uploaded/archive-confirmed rows:", uploaded.length);
console.log("Uploaded IDs:", uploaded.map((row) =>
  String(row.level_id) + " " + String(row.title || "") + " " +
  String(row.archive_url || "")
).join(" | "));

const uploadedWithData = await read("levels?" + new URLSearchParams({
  select: "level_id",
  status: "eq.uploaded",
  level_data: "not.is.null",
  limit: "1000",
}));
const uploadedWithoutData = await read("levels?" + new URLSearchParams({
  select: "level_id",
  status: "eq.uploaded",
  level_data: "is.null",
  limit: "1000",
}));
console.log("Uploaded rows retaining canonical playable data:", uploadedWithData.length);
console.log("Uploaded rows without a canonical Supabase payload:", uploadedWithoutData.length);
if (uploadedWithoutData.length) {
  console.log("Uploaded IDs missing their Supabase source payload:", uploadedWithoutData.map((row) => String(row.level_id)).join(", "));
}
// Trigger a final post-restoration integrity audit; this file is read-only.
