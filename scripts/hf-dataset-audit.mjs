// Read-only coverage check against a public Hugging Face metadata-only GD dump.
// Does not download or use level_string data and never writes to Supabase or Archive.
import { readFile, writeFile } from "node:fs/promises";

const DATASET_URL = "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2026_50k_rated_nodata/2026_50k_rated_nodata.jsonl";
const MAX_BYTES = 60 * 1024 * 1024;

const snapshot = JSON.parse(await readFile("migration/d1-export.json", "utf8"));
const targets = new Map(snapshot.rows.map((row) => [String(row.level_id), row]));
if (targets.size !== snapshot.rows.length) throw new Error("D1 export contains duplicate IDs.");

const response = await fetch(DATASET_URL, {
  headers: {
    accept: "application/octet-stream",
    "user-agent": "GDLevelArchive-metadata-audit/1.0 (+https://github.com/theogitty/gd-level-archive)",
  },
  redirect: "follow",
  signal: AbortSignal.timeout(120000),
});
if (!response.ok) throw new Error(`Hugging Face returned HTTP ${response.status}.`);
const declared = Number(response.headers.get("content-length") || 0);
if (declared > MAX_BYTES) throw new Error(`Dataset file exceeds the ${MAX_BYTES} byte safety limit.`);
const raw = Buffer.from(await response.arrayBuffer());
if (raw.length > MAX_BYTES) throw new Error(`Downloaded file exceeded the ${MAX_BYTES} byte safety limit.`);

const matches = [];
let parsed = 0;
for (const line of raw.toString("utf8").split(/\r?\n/)) {
  if (!line.trim()) continue;
  let row;
  try { row = JSON.parse(line); } catch { throw new Error("Dataset contains invalid JSONL."); }
  parsed++;
  const id = String(row.level_id ?? "");
  if (!targets.has(id)) continue;
  const source = targets.get(id);
  let old = {};
  try { old = JSON.parse(source.metadata_json || "{}"); } catch {}
  matches.push({
    level_id: id,
    archive_title: source.title || "",
    archive_creator: old.author || "",
    dataset_level_name: row.level_name || "",
    dataset_creator_id: row.player_id ?? null,
    dataset_stars: row.stars ?? null,
    dataset_likes: row.likes ?? null,
    dataset_game_version: row.game_version ?? null,
    dataset_upload_date: row.upload_date ?? null,
    dataset_update_date: row.update_date ?? null,
  });
}
matches.sort((a,b)=>Number(a.level_id)-Number(b.level_id));
const summary = {
  source_exported_at: snapshot.exportedAt ?? null,
  queued_rows: snapshot.rows.length,
  dataset: "yusp48/geometry-dash-levels · 2026_50k_rated_nodata",
  dataset_source_file_bytes: raw.length,
  dataset_rows_parsed: parsed,
  queued_ids_found_in_rated_dump: matches.length,
  queued_ids_not_found_in_rated_dump: snapshot.rows.length - matches.length,
  important: "This dataset subset contains metadata only. It was used solely for an ID-coverage check; no level strings were downloaded or redistributed. The dataset repository has no clearly declared license in its card metadata, so its level strings are not used for archival uploads.",
  matches,
};
const csvColumns = Object.keys(matches[0] || {
  level_id: "", archive_title: "", archive_creator: "", dataset_level_name: "",
  dataset_creator_id: "", dataset_stars: "", dataset_likes: "",
  dataset_game_version: "", dataset_upload_date: "", dataset_update_date: "",
});
const esc = (v) => '"' + String(v ?? "").replaceAll('"','""') + '"';
const csv = [csvColumns.join(","), ...matches.map(row=>csvColumns.map(k=>esc(row[k])).join(","))].join("\n") + "\n";
await writeFile("hf-dataset-audit.json", JSON.stringify(summary,null,2)+"\n");
await writeFile("hf-dataset-audit.csv", csv);
const md = [
  "## Hugging Face metadata-only coverage check",
  "",
  `- Queue IDs checked: **${summary.queued_rows}**`,
  `- Dataset rows parsed: **${summary.dataset_rows_parsed}**`,
  `- Queue IDs found in rated dump: **${summary.queued_ids_found_in_rated_dump}**`,
  `- Queue IDs not found in rated dump: **${summary.queued_ids_not_found_in_rated_dump}**`,
  "",
  "> Metadata-only audit. No level strings were downloaded or used. No Supabase or Internet Archive data was changed. No dataset license was assumed.",
  "",
  "Full matches are attached as JSON and CSV artifacts.",
].join("\n");
console.log(JSON.stringify({
  queueIdsChecked: summary.queued_rows,
  datasetRowsParsed: parsed,
  matches: matches.length,
  notFound: summary.queued_rows - matches.length,
},null,2));
if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY,md+"\n");
