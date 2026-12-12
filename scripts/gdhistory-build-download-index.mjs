import { readFile, writeFile } from "node:fs/promises";

const exportData = JSON.parse(await readFile("migration/d1-export.json", "utf8"));
const sourceRows = (exportData.rows ?? []).map((row) => {
  const metadata = typeof row.metadata_json === "string"
    ? JSON.parse(row.metadata_json || "{}")
    : (row.metadata_json ?? {});
  return {
    id: String(row.level_id),
    title: row.title ?? metadata.name ?? "",
    author: metadata.author ?? "unknown",
  };
});
const ids = [...new Set(sourceRows.map((row) => row.id))]
  .filter((id) => /^[0-9]+$/.test(id));

const headers = {
  accept: "application/json",
  "user-agent": "GD-Level-Archive-public-backup-index/1.0",
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const searchHits = [];

for (let index = 0; index < ids.length; index += 100) {
  const batch = ids.slice(index, index + 100);
  const url = new URL("https://history.geometrydash.eu/api/v1/search/level/advanced/");
  url.searchParams.set("limit", String(batch.length));
  url.searchParams.set("filter", \`online_id IN [\${batch.join(", ")}]\`);
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(60000),
  });
  const body = await response.text();
  console.log(\`Search batch \${Math.floor(index / 100) + 1}: HTTP \${response.status}\`);
  if (!response.ok) {
    throw new Error(\`GDHistory search failed (HTTP \${response.status}): \${body.slice(0, 500)}\`);
  }
  const parsed = JSON.parse(body);
  if (!Array.isArray(parsed.hits)) throw new Error("GDHistory returned an unexpected search response.");
  searchHits.push(...parsed.hits);
  await sleep(500);
}

const queueById = new Map(sourceRows.map((row) => [row.id, row]));
const candidates = searchHits
  .filter((hit) => hit.is_public === true && hit.cache_level_string_available === true)
  .map((hit) => ({
    ...queueById.get(String(hit.online_id)),
    id: String(hit.online_id),
    gdHistoryName: hit.cache_level_name ?? "",
    gdHistoryAuthor: hit.cache_username ?? "",
    likes: hit.cache_likes ?? null,
    versions: hit.cache_available_versions ?? 0,
  }))
  .filter((item) => item.title)
  .sort((a, b) => Number(a.id) - Number(b.id));

console.log(\`Found \${candidates.length} public queued levels with cached playable data.\`);
const downloads = [];
const noRecord = [];
const errors = [];

for (let index = 0; index < candidates.length; index++) {
  const item = candidates[index];
  const url = \`https://history.geometrydash.eu/api/v1/level/\${item.id}/\`;
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
    const body = await response.text();
    if (!response.ok) {
      errors.push({ id: item.id, status: response.status, message: body.slice(0, 250) });
      console.log(\`[\${index + 1}/\${candidates.length}] \${item.id}: HTTP \${response.status}; skipped\`);
    } else {
      const detail = JSON.parse(body);
      const records = Array.isArray(detail.records) ? detail.records : [];
      const available = records
        .filter((record) => record.level_string_available === true && record.id != null)
        .sort((a, b) => Number(b.downloads ?? 0) - Number(a.downloads ?? 0));
      if (available.length) {
        const chosen = available[0];
        downloads.push({
          id: item.id,
          title: item.title,
          author: item.author,
          gdHistoryName: item.gdHistoryName,
          gdHistoryAuthor: item.gdHistoryAuthor,
          likes: item.likes,
          versions: item.versions,
          recordId: String(chosen.id),
          recordDownloads: chosen.downloads ?? null,
          gameVersion: chosen.game_version ?? null,
          downloadUrl: \`https://history.geometrydash.eu/level/\${item.id}/\${chosen.id}/download/gdlvl/\`,
        });
        console.log(\`[\${index + 1}/\${candidates.length}] \${item.id}: record \${chosen.id} available\`);
      } else {
        noRecord.push(item.id);
        console.log(\`[\${index + 1}/\${candidates.length}] \${item.id}: no downloadable record found\`);
      }
    }
  } catch (error) {
    errors.push({ id: item.id, message: error?.message ?? String(error) });
    console.log(\`[\${index + 1}/\${candidates.length}] \${item.id}: \${error?.message ?? String(error)}; skipped\`);
  }

  if (index < candidates.length - 1) await sleep(1100);
}

const result = {
  generatedAt: new Date().toISOString(),
  source: "GDHistory public API",
  sourceArchiveRowCount: sourceRows.length,
  searchMatchCount: searchHits.length,
  playablePublicCandidateCount: candidates.length,
  downloadLinkCount: downloads.length,
  noRecordCount: noRecord.length,
  errorCount: errors.length,
  downloads,
  noRecord,
  errors,
};
await writeFile("migration/gdhistory-downloads.json", JSON.stringify(result, null, 2) + "\n");
console.log("SUMMARY:", JSON.stringify({
  sourceRows: result.sourceArchiveRowCount,
  searchMatches: result.searchMatchCount,
  playablePublicCandidates: result.playablePublicCandidateCount,
  downloadableRecords: result.downloadLinkCount,
  noRecord: result.noRecordCount,
  errors: result.errorCount,
}));
