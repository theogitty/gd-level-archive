// Import matching rows from the publicly available 2024 Geometry Dash dataset.
// The dataset's metadata-only file preserves row order; the viewer exposes rows 0..19682.
// This script verifies row index, level ID, full compressed string and decompressed format
// before patching only existing pending records with empty level_data.
// It never changes status and never uploads to Internet Archive.
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { gunzipSync } from "node:zlib";
import { supabaseOffsetPage } from "./supabase-offset-pagination.mjs";

const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error("Missing SUPABASE_URL or Supabase secret key.");

const dbHeaders = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  "content-type": "application/json",
};

async function rest(path, options = {}) {
  const response = await fetch(base + "/rest/v1/" + path, {
    ...options,
    headers: { ...dbHeaders, ...(options.headers || {}) },
    signal: AbortSignal.timeout(60000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error("Supabase REST HTTP " + response.status + ": " + body.slice(0, 400));
  return body ? JSON.parse(body) : null;
}

async function readPending() {
  const rows = [];
  for (let offset = 0; offset < 10000; offset += 1000) {
    const query = new URL(base + "/rest/v1/levels");
    query.searchParams.set("select", "level_id,status,title,level_data,metadata_json");
    query.searchParams.set("status", "eq.pending");
    query.searchParams.set("order", "level_id.asc");
    const pageUrl = supabaseOffsetPage(query, offset, 1000);
    const response = await fetch(pageUrl, {
      headers: dbHeaders,
      signal: AbortSignal.timeout(30000),
    });
    const body = await response.text();
    if (!response.ok) throw new Error("Supabase queue read HTTP " + response.status + ": " + body.slice(0, 300));
    const page = body ? JSON.parse(body) : [];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

async function scanMetadata(wanted) {
  const url = "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2024_300k_nodata/2024_300k_nodata.jsonl";
  const response = await fetch(url, { signal: AbortSignal.timeout(300000) });
  if (!response.ok || !response.body) throw new Error("Metadata snapshot HTTP " + response.status);
  const lines = createInterface({ input: Readable.fromWeb(response.body), crlfDelay: Infinity });
  const matches = [];
  let rowIndex = 0;
  for await (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { rowIndex++; continue; }
    const id = String(row.level_id ?? "");
    if (wanted.has(id) && rowIndex < 19683) {
      matches.push({ id, rowIndex, name: String(row.level_name || "") });
    }
    rowIndex++;
  }
  console.log("Scanned", rowIndex, "metadata rows.");
  console.log("Existing pending IDs in accessible full-data slice:", matches.length);
  return matches;
}

async function getFullRow(match) {
  const url = new URL("https://datasets-server.huggingface.co/rows");
  url.searchParams.set("dataset", "yusp48/geometry-dash-levels");
  url.searchParams.set("config", "default");
  url.searchParams.set("split", "train");
  url.searchParams.set("offset", String(match.rowIndex));
  url.searchParams.set("length", "1");

  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(60000),
      });
      const body = await response.text();
      if (!response.ok) throw new Error("Dataset rows HTTP " + response.status + ": " + body.slice(0, 250));
      const data = JSON.parse(body);
      const item = data.rows?.[0];
      if (!item || Number(item.row_idx) !== match.rowIndex || String(item.row?.level_id ?? "") !== match.id) {
        throw new Error("Row-index verification failed for level " + match.id + ".");
      }
      if (Array.isArray(item.truncated_cells) && item.truncated_cells.includes("level_string")) {
        throw new Error("The dataset viewer truncated level_string for " + match.id + ".");
      }
      const encoded = typeof item.row.level_string === "string" ? item.row.level_string : "";
      if (encoded.length < 20) throw new Error("No complete encoded level_string for " + match.id + ".");
      const raw = gunzipSync(Buffer.from(encoded, "base64url")).toString("utf8");
      if (raw.length < 20 || !raw.includes(";") || !raw.includes(",")) {
        throw new Error("Decompressed data failed level-string validation for " + match.id + ".");
      }
      return { row: item.row, raw };
    } catch (error) {
      lastError = error;
      const transient = /TimeoutError|HTTP (429|500|502|503|504)|fetch failed|ECONNRESET|UND_ERR/.test(String(error));
      if (!transient || attempt === 3) break;
      await new Promise((resolve) => setTimeout(resolve, 3000 * (attempt + 1)));
    }
  }
  throw lastError || new Error("Could not retrieve dataset row for " + match.id + ".");
}

const lengthNames = ["tiny", "short", "medium", "long", "xl"];
const difficultyNames = { 0: "auto", 10: "easy", 20: "normal", 30: "hard", 40: "harder", 50: "insane" };

const pendingRows = await readPending();
const pendingById = new Map(pendingRows.map((row) => [String(row.level_id), row]));
console.log("Pending queue rows read:", pendingRows.length);

const matches = await scanMetadata(new Set(pendingById.keys()));
let cursor = 0;
let imported = 0;
let skipped = 0;
let failed = 0;

async function processMatch(match) {
  const oldRow = pendingById.get(match.id);
  if (!oldRow || oldRow.status !== "pending" || (typeof oldRow.level_data === "string" && oldRow.level_data.length > 0)) {
    console.log("SKIP " + match.id + ": no longer an empty pending row.");
    skipped++;
    return;
  }
  try {
    const { row: source, raw } = await getFullRow(match);
    const oldMeta = oldRow.metadata_json && typeof oldRow.metadata_json === "object" ? oldRow.metadata_json : {};
    const difficulty = source.demon
      ? "demon"
      : (source.auto ? "auto" : (difficultyNames[Number(source.difficulty_numerator)] || "unrated"));
    const length = lengthNames[Number(source.length)] || "tiny";
    const meta = {
      ...oldMeta,
      name: oldMeta.name || oldRow.title || String(source.level_name || ""),
      description: oldMeta.description || String(source.description || ""),
      playerID: oldMeta.playerID || String(source.player_id || ""),
      difficulty: oldMeta.difficulty || difficulty,
      length: oldMeta.length || length,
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
      dataSourceSnapshot: "2024_300k",
      dataSourceRowIndex: match.rowIndex,
      dataSourceNote: "Public dataset snapshot; matched by level ID and verified row index.",
    };

    const encodedBytes = Buffer.byteLength(raw, "utf8");
    // Match the existing archive importer's documented 7 MB level-data limit.
    if (encodedBytes > 7_000_000) {
      console.log("SKIP " + match.id + ": decompressed level data is " + encodedBytes + " bytes, above the 7 MB import limit.");
      skipped++;
      return;
    }

    const updated = await rest(
      "levels?level_id=eq." + encodeURIComponent(match.id) + "&status=eq.pending&level_data=is.null",
      {
        method: "PATCH",
        headers: { prefer: "return=representation" },
        body: JSON.stringify({ level_data: raw, metadata_json: meta, last_checked_at: null, last_error: null }),
      }
    );
    if (!Array.isArray(updated) || updated.length !== 1) {
      console.log("SKIP " + match.id + ": record changed concurrently; no overwrite was made.");
      skipped++;
      return;
    }
    console.log("IMPORTED " + match.id + " " + String(source.level_name || oldRow.title || "") +
      " raw_bytes=" + encodedBytes + " row_index=" + match.rowIndex);
    imported++;
  } catch (error) {
    console.log("FAILED " + match.id + ": " + String(error?.message || error).slice(0, 250));
    failed++;
  }
}

async function worker() {
  while (true) {
    const index = cursor++;
    if (index >= matches.length) return;
    await processMatch(matches[index]);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

await Promise.all(Array.from({ length: 3 }, () => worker()));
console.log("Dataset import finished: imported=" + imported + "; skipped=" + skipped + "; failed=" + failed + ".");
console.log("Only existing pending rows were updated. No Internet Archive uploads were attempted.");
