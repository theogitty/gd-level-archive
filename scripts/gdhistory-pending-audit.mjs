// Read-only GDHistory search-index audit for queue rows still missing level_data.
// Only uses the documented advanced search index; it does not call per-level
// detail/record endpoints or download files, so it cannot enqueue refresh tasks.
const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error("Missing Supabase connection.");

const headers = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  accept: "application/json",
};
async function read(path) {
  const response = await fetch(base + "/rest/v1/" + path, { headers, signal: AbortSignal.timeout(60000) });
  const body = await response.text();
  if (!response.ok) throw new Error("Supabase REST HTTP " + response.status + ": " + body.slice(0, 300));
  return body ? JSON.parse(body) : [];
}

const pending = await read("levels?select=level_id,title&status=eq.pending&level_data=is.null&limit=1000");
const ids = [...new Set(pending.map((row) => String(row.level_id)).filter((id) => /^\d+$/.test(id)))];
console.log("Pending queue IDs without playable data:", ids.length);

const api = "https://history.geometrydash.eu/api/v1/search/level/advanced/";
const batchSize = 75;
const indexed = new Map();

for (let offset = 0; offset < ids.length; offset += batchSize) {
  const batch = ids.slice(offset, offset + batchSize);
  const params = new URLSearchParams({
    limit: "1000",
    filter: "online_id IN [" + batch.join(", ") + "] AND cache_search_available = true",
    sort: "online_id:asc",
  });
  const response = await fetch(api + "?" + params, {
    headers: {
      accept: "application/json",
      "user-agent": "GDLevelArchive-read-only-pending-audit/1.0 (+https://github.com/theogitty/gd-level-archive)",
    },
    signal: AbortSignal.timeout(30000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error("GDHistory search HTTP " + response.status + ": " + body.slice(0, 350));
  const result = JSON.parse(body);
  if (!Array.isArray(result.hits)) throw new Error("GDHistory response did not contain hits.");
  for (const hit of result.hits) {
    const id = String(hit.online_id ?? "");
    if (!batch.includes(id)) continue;
    indexed.set(id, {
      id,
      name: String(hit.cache_level_name || ""),
      creator: String(hit.cache_username || ""),
      isPublic: hit.is_public === true,
      publicFlag: typeof hit.is_public === "boolean" ? hit.is_public : null,
      stringAvailable: hit.cache_level_string_available === true,
      versions: Number(hit.cache_available_versions || 0),
      needsUpdating: hit.cache_needs_updating === true,
      deleted: hit.is_deleted === true,
    });
  }
  console.log("Search batch " + (Math.floor(offset / batchSize) + 1) + "/" +
    Math.ceil(ids.length / batchSize) + ": " + result.hits.length + " result(s).");
  if (offset + batchSize < ids.length) await new Promise((resolve) => setTimeout(resolve, 1000));
}

const results = [...indexed.values()].sort((a,b) => Number(a.id) - Number(b.id));
const publicWithString = results.filter((x) => x.isPublic && x.stringAvailable && !x.deleted);
const publicNoString = results.filter((x) => x.isPublic && !x.stringAvailable && !x.deleted);
const privateWithString = results.filter((x) => x.publicFlag === false && x.stringAvailable);
console.log("GDHistory indexed queue matches:", results.length, "of", ids.length);
console.log("Public non-deleted cached-string candidates:", publicWithString.length);
console.log("Public non-deleted without cached strings:", publicNoString.length);
console.log("Non-public cached-string rows:", privateWithString.length);
for (const item of publicWithString) console.log("PUBLIC_CACHED_STRING", JSON.stringify(item));
console.log("Read-only search only: no per-level detail endpoints, file downloads, Supabase writes or IA uploads.");
