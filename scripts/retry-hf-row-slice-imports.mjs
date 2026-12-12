// Retry six rate-limited row-slice imports and one previously oversized record.
// Fetches one dataset row at a time; retries 429/5xx/timeouts with backoff.
// Patches only existing pending records with NULL level_data. No IA uploads.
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
const targetIds = new Set([
  "74711089", "93876054", "98936773", "86300402", "94074323", "102302803",
  "55089784",
]);

async function read(path, options = {}) {
  const response = await fetch(base + "/rest/v1/" + path, {
    ...options,
    headers: { ...dbHeaders, ...(options.headers || {}) },
    signal: AbortSignal.timeout(60000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error("Supabase REST HTTP " + response.status + ": " + body.slice(0, 400));
  return body ? JSON.parse(body) : null;
}

const pending = await read("levels?select=level_id,status,title,level_data,metadata_json&status=eq.pending&limit=1000");
const targetRows = new Map((pending || []).filter((row) => targetIds.has(String(row.level_id))).map((row) => [String(row.level_id), row]));
console.log("Target pending records found:", targetRows.size, "of", targetIds.size);

const matches = new Map();
const snapshot = await fetch(
  "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2024_300k_nodata/2024_300k_nodata.jsonl",
  { signal: AbortSignal.timeout(300000) }
);
if (!snapshot.ok || !snapshot.body) throw new Error("Metadata snapshot HTTP " + snapshot.status);
const lines = createInterface({ input: Readable.fromWeb(snapshot.body), crlfDelay: Infinity });
let rowIndex = 0;
for await (const line of lines) {
  if (!line.trim()) continue;
  let row;
  try { row = JSON.parse(line); } catch { rowIndex++; continue; }
  const id = String(row.level_id ?? "");
  if (targetIds.has(id) && rowIndex < 19683) matches.set(id, { id, rowIndex, name: String(row.level_name || "") });
  rowIndex++;
}
console.log("Target IDs with public full-data row offsets:", matches.size);

async function getRow(match) {
  const url = new URL("https://datasets-server.huggingface.co/rows");
  url.searchParams.set("dataset", "yusp48/geometry-dash-levels");
  url.searchParams.set("config", "default");
  url.searchParams.set("split", "train");
  url.searchParams.set("offset", String(match.rowIndex));
  url.searchParams.set("length", "1");
  let lastError;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(120000) });
      const body = await response.text();
      if (!response.ok) throw new Error("Dataset rows HTTP " + response.status + ": " + body.slice(0, 250));
      const data = JSON.parse(body);
      const item = data.rows?.[0];
      if (!item || Number(item.row_idx) !== match.rowIndex || String(item.row?.level_id ?? "") !== match.id) {
        throw new Error("Dataset row index/ID mismatch for " + match.id);
      }
      if (Array.isArray(item.truncated_cells) && item.truncated_cells.includes("level_string")) {
        throw new Error("Dataset truncated level_string for " + match.id);
      }
      const encoded = String(item.row.level_string || "");
      if (encoded.length < 20) throw new Error("Missing full level_string for " + match.id);
      const raw = gunzipSync(Buffer.from(encoded, "base64url")).toString("utf8");
      if (raw.length < 20 || !raw.includes(";") || !raw.includes(",")) throw new Error("Invalid decoded level string for " + match.id);
      return { source: item.row, raw };
    } catch (error) {
      lastError = error;
      const transient = /TimeoutError|HTTP (429|500|502|503|504)|fetch failed|ECONNRESET|UND_ERR/.test(String(error));
      if (!transient || attempt === 5) break;
      const wait = [15000, 30000, 60000, 90000, 120000][attempt];
      console.log("Retrying " + match.id + " after transient dataset error; attempt " + (attempt + 2) + " in " + wait / 1000 + "s.");
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw lastError || new Error("Could not retrieve " + match.id);
}

const lengthNames = ["tiny", "short", "medium", "long", "xl"];
const difficultyNames = { 0: "auto", 10: "easy", 20: "normal", 30: "hard", 40: "harder", 50: "insane" };
let imported = 0, skipped = 0, failed = 0;

for (const id of targetIds) {
  const old = targetRows.get(id);
  const match = matches.get(id);
  if (!old || old.status !== "pending" || (typeof old.level_data === "string" && old.level_data.length > 0) || !match) {
    console.log("SKIP " + id + ": not an empty pending row or no row offset found.");
    skipped++;
    continue;
  }
  try {
    const { source, raw } = await getRow(match);
    const bytes = Buffer.byteLength(raw, "utf8");
    // Supabase's direct PostgREST endpoint is used here, not the public Edge Function.
    // Cap at 16 MiB and reject anything larger rather than risk a giant DB write.
    if (bytes > 16 * 1024 * 1024) {
      console.log("SKIP " + id + ": raw data size " + bytes + " bytes exceeds safe 16 MiB retry cap.");
      skipped++;
      continue;
    }
    const metaOld = old.metadata_json && typeof old.metadata_json === "object" ? old.metadata_json : {};
    const difficulty = source.demon ? "demon" : (source.auto ? "auto" : (difficultyNames[Number(source.difficulty_numerator)] || "unrated"));
    const meta = {
      ...metaOld,
      name: metaOld.name || old.title || String(source.level_name || ""),
      description: metaOld.description || String(source.description || ""),
      playerID: metaOld.playerID || String(source.player_id || ""),
      difficulty: metaOld.difficulty || difficulty,
      length: metaOld.length || lengthNames[Number(source.length)] || "tiny",
      stars: Number(metaOld.stars ?? source.stars ?? 0),
      gameVersion: metaOld.gameVersion || String(source.game_version ?? ""),
      downloads: Number(metaOld.downloads ?? source.downloads ?? 0),
      version: Number(metaOld.version ?? source.version ?? 1),
      officialSong: Number(metaOld.officialSong ?? source.official_song ?? 0),
      customSong: String(metaOld.customSong ?? source.custom_song_id ?? "0"),
      twoPlayer: Boolean(metaOld.twoPlayer ?? source.two_player),
      auto: Boolean(metaOld.auto ?? source.auto),
      verifiedCoins: Boolean(metaOld.verifiedCoins ?? source.verified_coins),
      starsRequested: Number(metaOld.starsRequested ?? source.stars_requested ?? 0),
      epicValue: Number(metaOld.epicValue ?? source.epic ?? 0),
      demonType: Number(metaOld.demonType ?? source.demon_difficulty ?? 0),
      coins: Number(metaOld.coins ?? source.coins ?? 0),
      objects: Number(metaOld.objects ?? source.objects ?? 0),
      editorTime: Number(metaOld.editorTime ?? source.editor_time ?? 0),
      totalEditorTime: Number(metaOld.totalEditorTime ?? source.editor_time_copies ?? 0),
      uploadDate: metaOld.uploadDate || String(source.upload_date || ""),
      dataSource: "yusp48/geometry-dash-levels",
      dataSourceSnapshot: "2024_300k",
      dataSourceRowIndex: match.rowIndex,
      dataSourceNote: "Public dataset snapshot; matched by level ID and verified row index.",
    };
    const updated = await read(
      "levels?level_id=eq." + encodeURIComponent(id) + "&status=eq.pending&level_data=is.null",
      {
        method: "PATCH",
        headers: { prefer: "return=representation" },
        body: JSON.stringify({ level_data: raw, metadata_json: meta, last_checked_at: null, last_error: null }),
      }
    );
    if (!Array.isArray(updated) || updated.length !== 1) {
      console.log("SKIP " + id + ": record changed concurrently; did not overwrite.");
      skipped++;
    } else {
      console.log("IMPORTED " + id + " " + String(source.level_name || old.title || "") + " raw_bytes=" + bytes);
      imported++;
    }
  } catch (error) {
    console.log("FAILED " + id + ": " + String(error?.message || error).slice(0, 300));
    failed++;
  }
  await new Promise((resolve) => setTimeout(resolve, 10000));
}
console.log("Retry import finished: imported=" + imported + "; skipped=" + skipped + "; failed=" + failed + ".");
console.log("No Internet Archive uploads attempted.");
