// Read-only coverage check against metadata-only Geometry Dash dumps on Hugging Face.
// These files omit level_string. This script never downloads raw level strings and
// never writes to Supabase or Internet Archive.
import { readFile, writeFile } from "node:fs/promises";

const SOURCES = [
  {
    key: "2026_50k_rated_nodata",
    url: "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2026_50k_rated_nodata/2026_50k_rated_nodata.jsonl",
    maxBytes: 60 * 1024 * 1024,
  },
  {
    key: "2024_300k_nodata",
    url: "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2024_300k_nodata/2024_300k_nodata.jsonl",
    maxBytes: 300 * 1024 * 1024,
  },
];

const snapshot = JSON.parse(await readFile("migration/d1-export.json", "utf8"));
const targets = new Map(snapshot.rows.map((row) => [String(row.level_id), row]));
if (targets.size !== snapshot.rows.length) throw new Error("D1 export contains duplicate IDs.");

function mapMatch(id, row, sourceKey) {
  const source = targets.get(id);
  let old = {};
  try { old = JSON.parse(source?.metadata_json || "{}"); } catch {}
  return {
    level_id: id,
    archive_title: source?.title || "",
    archive_creator: old.author || "",
    dataset_source: sourceKey,
    dataset_level_name: row.level_name || row.name || row.title || "",
    dataset_creator_id: row.player_id ?? row.creator_id ?? null,
    dataset_stars: row.stars ?? null,
    dataset_likes: row.likes ?? null,
    dataset_game_version: row.game_version ?? null,
    dataset_upload_date: row.upload_date ?? null,
    dataset_update_date: row.update_date ?? null,
  };
}

async function auditSource(source) {
  const response = await fetch(source.url, {
    headers: {
      accept: "application/octet-stream",
      "user-agent": "GDLevelArchive-metadata-audit/1.0 (+https://github.com/theogitty/gd-level-archive)",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(180000),
  });
  if (!response.ok) throw new Error(`Hugging Face ${source.key} returned HTTP ${response.status}.`);
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > source.maxBytes) throw new Error(`${source.key} exceeded the declared size limit.`);
  if (!response.body) throw new Error(`${source.key} response did not contain a body.`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const matches = new Map();
  let pending = "";
  let bytes = 0;
  let rowsParsed = 0;
  let sampleKeys = null;
  let sampleMatchKeys = null;

  function parseLine(line) {
    if (!line.trim()) return;
    let row;
    try { row = JSON.parse(line); } catch { throw new Error(`${source.key} contains invalid JSONL.`); }
    rowsParsed++;
    if (sampleKeys === null) sampleKeys = Object.keys(row);
    const id = String(row.level_id ?? row.id ?? "");
    if (!targets.has(id)) return;
    if (sampleMatchKeys === null) sampleMatchKeys = Object.keys(row);
    matches.set(id, mapMatch(id, row, source.key));
  }

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > source.maxBytes) throw new Error(`${source.key} exceeded the download size limit.`);
    pending += decoder.decode(value, { stream: true });
    let newline;
    while ((newline = pending.indexOf("\n")) !== -1) {
      parseLine(pending.slice(0, newline).replace(/\r$/, ""));
      pending = pending.slice(newline + 1);
    }
  }
  pending += decoder.decode();
  if (pending.trim()) parseLine(pending.replace(/\r$/, ""));

  return {
    key: source.key,
    bytes,
    rows_parsed: rowsParsed,
    matched_queue_ids: matches.size,
    sample_row_keys: sampleKeys,
    sample_match_keys: sampleMatchKeys,
    matches,
  };
}

const results = [];
for (const source of SOURCES) {
  console.log(`Starting metadata-only scan: ${source.key}`);
  results.push(await auditSource(source));
  const result = results.at(-1);
  console.log(`${source.key}: parsed ${result.rows_parsed} rows; matched ${result.matched_queue_ids} queue IDs.`);
}

const union = new Map();
for (const result of results) {
  for (const [id, match] of result.matches) {
    const existing = union.get(id) || { level_id: id, archive_title: match.archive_title, archive_creator: match.archive_creator, sources: [] };
    existing.sources.push(result.key);
    existing.dataset_level_name = match.dataset_level_name || existing.dataset_level_name || "";
    existing.dataset_creator_id = match.dataset_creator_id ?? existing.dataset_creator_id ?? null;
    existing.dataset_stars = match.dataset_stars ?? existing.dataset_stars ?? null;
    existing.dataset_likes = match.dataset_likes ?? existing.dataset_likes ?? null;
    existing.dataset_game_version = match.dataset_game_version ?? existing.dataset_game_version ?? null;
    existing.dataset_upload_date = match.dataset_upload_date ?? existing.dataset_upload_date ?? null;
    existing.dataset_update_date = match.dataset_update_date ?? existing.dataset_update_date ?? null;
    union.set(id, existing);
  }
}
const mergedMatches = [...union.values()].sort((a,b)=>Number(a.level_id)-Number(b.level_id));
const perSource = Object.fromEntries(results.map(x=>[x.key,x.matched_queue_ids]));
const creatorCounts = {};
for (const m of mergedMatches) creatorCounts[m.archive_creator] = (creatorCounts[m.archive_creator] || 0) + 1;
const summary = {
  source_exported_at: snapshot.exportedAt ?? null,
  queued_rows: snapshot.rows.length,
  datasets: results.map(({key,bytes,rows_parsed,matched_queue_ids,sample_row_keys,sample_match_keys})=>({
    key,bytes,rows_parsed,matched_queue_ids,sample_row_keys,sample_match_keys
  })),
  unique_queue_ids_found_in_either_metadata_dump: mergedMatches.length,
  queue_ids_found_in_neither_dump: snapshot.rows.length - mergedMatches.length,
  queue_ids_found_in_both_dumps: results.length === 2
    ? [...results[0].matches.keys()].filter(id=>results[1].matches.has(id)).length : 0,
  queue_ids_found_only_in_2024_dump: results.length === 2
    ? [...results[1].matches.keys()].filter(id=>!results[0].matches.has(id)).length : 0,
  queue_ids_found_only_in_2026_dump: results.length === 2
    ? [...results[0].matches.keys()].filter(id=>!results[1].matches.has(id)).length : 0,
  matches_by_creator: creatorCounts,
  important: "Both scanned subsets are metadata-only. Their full companion subsets contain raw level strings, but the dataset repository did not declare a clear redistribution license. No level strings were downloaded or used; no Supabase or Internet Archive data was changed.",
  matches: mergedMatches,
  per_source_matches: results.map(x=>({source:x.key,level_ids:[...x.matches.keys()].sort((a,b)=>Number(a)-Number(b))})),
};
const csvColumns = [
  "level_id","archive_title","archive_creator","sources","dataset_level_name",
  "dataset_creator_id","dataset_stars","dataset_likes","dataset_game_version",
  "dataset_upload_date","dataset_update_date",
];
const esc = (v) => '"' + String(Array.isArray(v)?v.join(";"):v ?? "").replaceAll('"','""') + '"';
const csv = [csvColumns.join(","),...mergedMatches.map(row=>csvColumns.map(k=>esc(row[k])).join(","))].join("\n")+"\n";
await writeFile("hf-dataset-audit.json",JSON.stringify(summary,null,2)+"\n");
await writeFile("hf-dataset-audit.csv",csv);
const md = [
  "## Hugging Face metadata-only coverage check",
  "",
  `- Queue IDs checked: **${summary.queued_rows}**`,
  ...results.map(x=>`- ${x.key}: **${x.rows_parsed.toLocaleString()}** rows, **${x.matched_queue_ids}** queue matches`),
  `- Unique queue IDs found in either dump: **${summary.unique_queue_ids_found_in_either_metadata_dump}**`,
  `- Queue IDs not found in either dump: **${summary.queue_ids_found_in_neither_dump}**`,
  `- IDs found in both dumps: **${summary.queue_ids_found_in_both_dumps}**`,
  "",
  "> Metadata-only coverage audit. No level strings were downloaded or used. No Supabase or Internet Archive data was changed. No redistribution license was assumed.",
  "",
  "Full matches are attached as JSON and CSV artifacts.",
].join("\n");
console.log(JSON.stringify({
  queueIdsChecked: summary.queued_rows,
  perSourceMatches: perSource,
  uniqueMatches: mergedMatches.length,
  notFoundInEither: summary.queue_ids_found_in_neither_dump,
  matchesByCreator: creatorCounts,
},null,2));
if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY,md+"\n");
