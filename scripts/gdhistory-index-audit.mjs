// Read-only GDHistory Meilisearch index audit for the existing D1 export.
// This script makes search-index GET requests only. It never calls per-level
// detail/record endpoints, downloads level files, or writes to Supabase/Archive.
import { readFile, writeFile } from "node:fs/promises";

const API = "https://history.geometrydash.eu/api/v1/search/level/advanced/";
const BATCH_SIZE = 75;
const PAUSE_MS = 1000;

const snapshot = JSON.parse(await readFile("migration/d1-export.json", "utf8"));
if (!Array.isArray(snapshot.rows) || snapshot.rows.length === 0) {
  throw new Error("The D1 export does not contain any rows.");
}

const ids = [...new Set(snapshot.rows.map((row) => String(row.level_id)).filter((id) => /^\d+$/.test(id)))];
if (ids.length !== snapshot.rows.length) {
  throw new Error(`Expected unique numeric IDs for all export rows; found ${ids.length} IDs for ${snapshot.rows.length} rows.`);
}
const expected = new Set(ids);
const hitsById = new Map();

for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
  const batch = ids.slice(offset, offset + BATCH_SIZE);
  const filter = `online_id IN [${batch.join(", ")}] AND cache_search_available = true`;
  const params = new URLSearchParams({
    limit: "1000",
    filter,
    sort: "online_id:asc",
  });
  const url = API + "?" + params.toString();
  const response = await fetch(url, {
    method: "GET",
    headers: {
      accept: "application/json",
      "user-agent": "GDLevelArchive-read-only-index-audit/1.0 (+https://github.com/theogitty/gd-level-archive)",
    },
    signal: AbortSignal.timeout(20000),
  });
  const bodyText = await response.text();
  if (!response.ok) {
    throw new Error(`GDHistory search returned HTTP ${response.status}: ${bodyText.slice(0, 500)}`);
  }

  let payload;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    throw new Error("GDHistory search returned a non-JSON response.");
  }
  if (!Array.isArray(payload.hits)) {
    throw new Error("GDHistory search response did not contain a hits array.");
  }

  for (const hit of payload.hits) {
    const id = String(hit.online_id ?? "");
    if (!expected.has(id)) continue;
    hitsById.set(id, {
      level_id: id,
      name: hit.cache_level_name ?? "",
      creator: hit.cache_username ?? "",
      stars: hit.cache_stars ?? null,
      likes: hit.cache_likes ?? null,
      downloads: hit.cache_downloads ?? null,
      level_string_available: hit.cache_level_string_available === true,
      is_public: typeof hit.is_public === "boolean" ? hit.is_public : null,
      available_versions: hit.cache_available_versions ?? null,
      needs_updating: hit.cache_needs_updating === true,
      deleted: hit.is_deleted === true,
      search_available: hit.cache_search_available === true,
    });
  }

  console.log(`Searched batch ${Math.floor(offset / BATCH_SIZE) + 1}/${Math.ceil(ids.length / BATCH_SIZE)} (${batch.length} IDs); ${payload.hits.length} index hit(s).`);
  if (offset + BATCH_SIZE < ids.length) {
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
}

const indexed = [...hitsById.values()].sort((a, b) => Number(a.level_id) - Number(b.level_id));
const withString = indexed.filter((item) => item.level_string_available);
const withoutString = indexed.filter((item) => !item.level_string_available);
const publicWithString = indexed.filter((item) => item.is_public === true && item.level_string_available);
const nonPublicWithString = indexed.filter((item) => item.is_public === false && item.level_string_available);
const publicWithoutString = indexed.filter((item) => item.is_public === true && !item.level_string_available);
const publicFlagMissing = indexed.filter((item) => item.is_public === null);
const notIndexed = ids.filter((id) => !hitsById.has(id));
const summary = {
  source_exported_at: snapshot.exportedAt ?? null,
  source_rows: snapshot.rows.length,
  unique_ids_checked: ids.length,
  index_matches: indexed.length,
  indexed_with_cached_level_string: withString.length,
  indexed_without_cached_level_string: withoutString.length,
  indexed_public_with_cached_level_string: publicWithString.length,
  indexed_non_public_with_cached_level_string: nonPublicWithString.length,
  indexed_public_without_cached_level_string: publicWithoutString.length,
  indexed_without_public_flag: publicFlagMissing.length,
  not_found_in_search_index: notIndexed.length,
  note: "Search results include is_public because GDHistory indexes its serialized level record. These are index snapshots and may lag current visibility or cache state. A public flag plus a cached-string flag is a stronger candidate, not a verified download. No per-level detail/record endpoints or file downloads were used; no Supabase or Internet Archive data was changed.",
  matches: indexed,
  not_indexed_ids: notIndexed,
};

const csvColumns = [
  "level_id", "name", "creator", "stars", "likes", "downloads",
  "level_string_available", "is_public", "available_versions", "needs_updating",
  "deleted", "search_available",
];
const csvCell = (value) => '"' + String(value ?? "").replaceAll('"', '""') + '"';
const csv = [
  csvColumns.join(","),
  ...indexed.map((item) => csvColumns.map((key) => csvCell(item[key])).join(",")),
].join("\n") + "\n";

await writeFile("gdhistory-index-audit.json", JSON.stringify(summary, null, 2) + "\n");
await writeFile("gdhistory-index-audit.csv", csv);

const markdown = [
  "## GDHistory search-index audit",
  "",
  "| Measure | Count |",
  "|---|---:|",
  `| Supabase/D1 export rows checked | ${summary.unique_ids_checked} |`,
  `| Matches in GDHistory search index | ${summary.index_matches} |`,
  `| Indexed with cached level string | ${summary.indexed_with_cached_level_string} |`,
  `| Indexed without cached level string | ${summary.indexed_without_cached_level_string} |`,
  `| Public and cached string available | ${summary.indexed_public_with_cached_level_string} |`,
  `| Non-public but cached string available | ${summary.indexed_non_public_with_cached_level_string} |`,
  `| Public, no cached string | ${summary.indexed_public_without_cached_level_string} |`,
  `| Missing public flag in result | ${summary.indexed_without_public_flag} |`,
  `| Not found in search index | ${summary.not_found_in_search_index} |`,
  "",
  "> **Important:** These are GDHistory search-index snapshots, not live download tests. The index includes `is_public`, but values may lag changes. Public entries with a cached string are candidates only; no level record/detail endpoints or file downloads were requested. No Supabase or Internet Archive data was changed.",
  "",
  "Full results are attached as the `gdhistory-index-audit` workflow artifact (JSON and CSV).",
].join("\n");
console.log(JSON.stringify({
  sourceRows: summary.source_rows,
  checked: summary.unique_ids_checked,
  indexMatches: summary.index_matches,
  withCachedLevelString: summary.indexed_with_cached_level_string,
  withoutCachedLevelString: summary.indexed_without_cached_level_string,
  publicWithCachedLevelString: summary.indexed_public_with_cached_level_string,
  nonPublicWithCachedLevelString: summary.indexed_non_public_with_cached_level_string,
  publicFlagMissing: summary.indexed_without_public_flag,
  notIndexed: summary.not_found_in_search_index,
}, null, 2));
process.env.GITHUB_STEP_SUMMARY && await writeFile(process.env.GITHUB_STEP_SUMMARY, markdown + "\n");
