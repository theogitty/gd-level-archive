// Stream only the 64 full-data shards already mapped to queued IDs.
// Patches existing pending rows with NULL level_data only. Never uploads to IA.
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { gunzipSync } from "node:zlib";

const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error("Missing SUPABASE_URL or Supabase secret key.");

const dbHeaders = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  "content-type": "application/json",
};
const maxRawBytes = 16 * 1024 * 1024;

async function rest(path, options = {}) {
  const response = await fetch(base + "/rest/v1/" + path, {
    ...options,
    headers: { ...dbHeaders, ...(options.headers || {}) },
    signal: AbortSignal.timeout(180000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error("Supabase REST HTTP " + response.status + ": " + body.slice(0, 400));
  return body ? JSON.parse(body) : null;
}

const pendingRows = await rest("levels?select=level_id,title,metadata_json&status=eq.pending&limit=1000");
const readyRows = await rest("levels?select=level_id&status=eq.pending&level_data=not.is.null&limit=1000");
const pendingById = new Map((pendingRows || []).map((row) => [String(row.level_id), row]));
const readyIds = new Set((readyRows || []).map((row) => String(row.level_id)));
const targetIds = new Set([...pendingById.keys()].filter((id) => !readyIds.has(id)));

console.log("Pending queue:", pendingById.size, "already equipped:", readyIds.size, "remaining candidates:", targetIds.size);

const jobs = [
  ...[7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,40,41,42]
    .map((n) => ({ dataset: "2024_300k", path: "2024_300k/levels-v1-" + String(n).padStart(5,"0") + ".jsonl", shard: n })),
  ...[1,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29]
    .map((n) => ({ dataset: "2026_50k_rated", path: "2026_50k_rated/levels-v2-" + String(n).padStart(5,"0") + ".jsonl", shard: n })),
];

const lengthNames = ["tiny", "short", "medium", "long", "xl"];
const difficultyNames = { 0: "auto", 10: "easy", 20: "normal", 30: "hard", 40: "harder", 50: "insane" };
let imported = 0, skipped = 0, failed = 0, scannedFiles = 0;

async function importRow(source, job) {
  const id = String(source.level_id ?? "");
  if (!targetIds.has(id)) return;
  const old = pendingById.get(id);
  const encoded = typeof source.level_string === "string" ? source.level_string : "";
  if (!old || !encoded || encoded.length < 20) {
    console.log("SKIP " + id + ": source row has no complete level string.");
    skipped++;
    targetIds.delete(id);
    return;
  }

  let raw;
  try {
    raw = gunzipSync(Buffer.from(encoded, "base64url")).toString("utf8");
  } catch (error) {
    console.log("SKIP " + id + ": gzip decode failed: " + String(error).slice(0, 180));
    skipped++;
    targetIds.delete(id);
    return;
  }

  const bytes = Buffer.byteLength(raw, "utf8");
  if (bytes < 20 || !raw.includes(";") || !raw.includes(",")) {
    console.log("SKIP " + id + ": decoded level string failed structural validation.");
    skipped++;
    targetIds.delete(id);
    return;
  }
  if (bytes > maxRawBytes) {
    console.log("SKIP " + id + ": decoded data " + bytes + " bytes exceeds safe 16 MiB cap.");
    skipped++;
    targetIds.delete(id);
    return;
  }

  const oldMeta = old.metadata_json && typeof old.metadata_json === "object" ? old.metadata_json : {};
  const difficulty = source.demon
    ? "demon"
    : (source.auto ? "auto" : (difficultyNames[Number(source.difficulty_numerator)] || "unrated"));
  const meta = {
    ...oldMeta,
    name: oldMeta.name || old.title || String(source.level_name || ""),
    description: oldMeta.description || String(source.description || ""),
    playerID: oldMeta.playerID || String(source.player_id || ""),
    difficulty: oldMeta.difficulty || difficulty,
    length: oldMeta.length || lengthNames[Number(source.length)] || "tiny",
    stars: Number(oldMeta.stars ?? source.stars ?? 0),
    gameVersion: oldMeta.gameVersion || String(source.game_version ?? ""),
    downloads: Number(oldMeta.downloads ?? source.downloads ?? 0),
    version: Number(oldMeta.version ?? source.version ?? 1),
    officialSong: Number(oldMeta.officialSong ?? source.official_song ?? 0),
    customSong: String(oldMeta.customSong ?? source.custom_song_id ?? "0"),
    twoPlayer: Boolean(oldMeta.twoPlayer ?? source.two_player),
    auto: Boolean(oldMeta.auto ?? source.auto),
    verifiedCoins: Boolean(oldMeta.verifiedCoins ?? source.verified_coins),
    starsRequested: Number(oldMeta.starsRequested ?? source.stars_requested ?? 0),
    epicValue: Number(oldMeta.epicValue ?? source.epic ?? 0),
    demonType: Number(oldMeta.demonType ?? source.demon_difficulty ?? 0),
    coins: Number(oldMeta.coins ?? source.coins ?? 0),
    objects: Number(oldMeta.objects ?? source.objects ?? 0),
    editorTime: Number(oldMeta.editorTime ?? source.editor_time ?? 0),
    totalEditorTime: Number(oldMeta.totalEditorTime ?? source.editor_time_copies ?? 0),
    uploadDate: oldMeta.uploadDate || String(source.upload_date || ""),
    dataSource: "yusp48/geometry-dash-levels",
    dataSourceSnapshot: job.dataset,
    dataSourceShard: job.shard,
    dataSourceNote: "Public Geometry Dash dataset; full level string decompressed and validated before import.",
  };

  const updated = await rest(
    "levels?level_id=eq." + encodeURIComponent(id) + "&status=eq.pending&level_data=is.null",
    {
      method: "PATCH",
      headers: { prefer: "return=representation" },
      body: JSON.stringify({ level_data: raw, metadata_json: meta, last_checked_at: null, last_error: null }),
    }
  );

  targetIds.delete(id);
  if (!Array.isArray(updated) || updated.length !== 1) {
    console.log("SKIP " + id + ": queue row was changed by another process; did not overwrite.");
    skipped++;
  } else {
    readyIds.add(id);
    imported++;
    console.log("IMPORTED " + id + " " + String(source.level_name || old.title || "") +
      " raw_bytes=" + bytes + " snapshot=" + job.dataset + " shard=" + job.shard);
  }
}

async function scanShard(job) {
  const url = "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/" + job.path;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      console.log("Starting shard", job.dataset, job.shard, "targets_remaining=", targetIds.size);
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        redirect: "follow",
        signal: AbortSignal.timeout(90 * 60 * 1000),
      });
      if (!response.ok || !response.body) {
        const detail = response.body ? (await response.text()).slice(0, 250) : "";
        throw new Error("Full shard fetch HTTP " + response.status + ": " + detail);
      }
      const reader = createInterface({ input: Readable.fromWeb(response.body), crlfDelay: Infinity });
      let rowCount = 0, matched = 0;
      for await (const line of reader) {
        if (!line.trim()) continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        rowCount++;
        const id = String(row.level_id ?? "");
        if (targetIds.has(id)) {
          matched++;
          await importRow(row, job);
          await new Promise((resolve) => setTimeout(resolve, 350));
        }
      }
      scannedFiles++;
      console.log("Finished shard", job.dataset, job.shard, "rows=", rowCount, "matches=", matched, "targets_remaining=", targetIds.size);
      return;
    } catch (error) {
      lastError = error;
      const transient = /HTTP (408|425|429|500|502|503|504)|fetch failed|ECONNRESET|UND_ERR|TimeoutError/i.test(String(error));
      if (!transient || attempt === 2) break;
      const wait = 30000 * (attempt + 1);
      console.log("Retrying shard", job.dataset, job.shard, "after error:", String(error).slice(0,180), "wait_s=", wait / 1000);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  failed++;
  console.log("FAILED SHARD", job.dataset, job.shard, String(lastError?.message || lastError).slice(0, 350));
}

for (const job of jobs) {
  if (targetIds.size === 0) break;
  await scanShard(job);
}

console.log("Bulk shard import complete: files_scanned=" + scannedFiles + "; imported=" + imported +
  "; skipped=" + skipped + "; failed_files=" + failed + "; candidate_ids_still_missing=" + targetIds.size + ".");
console.log("No Internet Archive uploads were attempted. All inserted data remains pending for the normal uploader.");
