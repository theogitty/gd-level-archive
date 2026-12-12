// Import five already-queued, publicly indexed retro levels from the
// kuzheren/geometry-dash-retro-levels dataset into Supabase.
// This only fills level_data on matching pending rows. It never uploads to IA.
import { gunzipSync, unzipSync, inflateSync, inflateRawSync } from "node:zlib";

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

const requestedIds = ["4727649", "1325476", "2842129", "1864168", "2891681"];
const where = requestedIds.map((id) => '"level_id"=' + id).join(" OR ");
const query = new URL("https://datasets-server.huggingface.co/filter");
query.searchParams.set("dataset", "kuzheren/geometry-dash-retro-levels");
query.searchParams.set("config", "default");
query.searchParams.set("split", "train");
query.searchParams.set("where", "(" + where + ")");
query.searchParams.set("offset", "0");
query.searchParams.set("length", "100");

let dataset;
let lastError;
for (let attempt = 0; attempt < 5; attempt++) {
  try {
    const response = await fetch(query, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(120000),
    });
    const body = await response.text();
    if (!response.ok) throw new Error("Hugging Face filter HTTP " + response.status + ": " + body.slice(0, 400));
    dataset = JSON.parse(body);
    if (!Array.isArray(dataset.rows)) throw new Error("Hugging Face response did not contain rows.");
    break;
  } catch (error) {
    lastError = error;
    const transient = String(error).includes("TimeoutError") ||
      /HTTP (429|500|502|503|504)/.test(String(error)) ||
      /fetch failed|ECONNRESET|UND_ERR/.test(String(error));
    if (!transient || attempt === 4) throw error;
    const wait = 10000 * (attempt + 1);
    console.log("Dataset provider transient error on attempt " + (attempt + 1) + "; retrying in " + (wait / 1000) + " seconds.");
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}
if (!dataset) throw lastError || new Error("The dataset query returned no result.");

const rowsById = new Map();
for (const item of dataset.rows) {
  const row = item?.row;
  const id = String(row?.level_id ?? "");
  if (requestedIds.includes(id) && typeof row.level_string === "string" && !item.truncated_cells?.includes("level_string")) {
    rowsById.set(id, row);
  }
}

const lengthNames = ["tiny", "short", "medium", "long", "xl"];
const difficultyNames = { 0: "auto", 10: "easy", 20: "normal", 30: "hard", 40: "harder", 50: "insane" };
let imported = 0;
let skipped = 0;

for (const id of requestedIds) {
  const source = rowsById.get(id);
  if (!source) {
    console.log("SKIP " + id + ": no complete level string in the public retro dataset response.");
    skipped++;
    continue;
  }

  let rawLevel = "";
  const encoded = String(source.level_string).trim();
  const packed = Buffer.from(encoded, "base64url");
  const decompressors = [gunzipSync, unzipSync, inflateSync, inflateRawSync];
  let decodeError;
  for (const decompress of decompressors) {
    try {
      rawLevel = decompress(packed).toString("utf8");
      if (rawLevel.length > 20 && rawLevel.includes(";") && rawLevel.includes(",")) break;
      rawLevel = "";
    } catch (error) {
      decodeError = error;
    }
  }
  // Accept an already-plain level string only when it passes the same structural checks.
  if (!rawLevel && encoded.length > 20 && encoded.includes(";") && encoded.includes(",")) rawLevel = encoded;
  if (!rawLevel) {
    console.log("SKIP " + id + ": level-string decoding failed; prefix=" +
      encoded.slice(0, 24) + " bytes=" + packed.subarray(0, 8).toString("hex") +
      " error=" + String(decodeError || "unsupported encoding").slice(0, 180));
    skipped++;
    continue;
  }
  if (rawLevel.length < 20 || !rawLevel.includes(";") || !rawLevel.includes(",")) {
    console.log("SKIP " + id + ": decompressed payload does not pass Geometry Dash level-string checks.");
    skipped++;
    continue;
  }

  const existingRows = await rest(
    "levels?select=level_id,status,title,level_data,metadata_json&level_id=eq." + id + "&limit=1"
  );
  const existing = existingRows?.[0];
  if (!existing) {
    console.log("SKIP " + id + ": not present in the archive queue.");
    skipped++;
    continue;
  }
  if (existing.status !== "pending" || (typeof existing.level_data === "string" && existing.level_data.length > 0)) {
    console.log("SKIP " + id + ": row is not an empty pending record.");
    skipped++;
    continue;
  }

  const difficulty = source.demon
    ? "demon"
    : (source.auto ? "auto" : (difficultyNames[Number(source.difficulty_numerator)] || "unrated"));
  const len = lengthNames[Number(source.length)] || "tiny";
  const oldMeta = existing.metadata_json && typeof existing.metadata_json === "object" ? existing.metadata_json : {};
  const newMeta = {
    ...oldMeta,
    name: oldMeta.name || existing.title || String(source.level_name || ""),
    description: oldMeta.description || String(source.description || ""),
    playerID: oldMeta.playerID || String(source.player_id || ""),
    difficulty: oldMeta.difficulty || difficulty,
    length: oldMeta.length || len,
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
    dataSource: "kuzheren/geometry-dash-retro-levels",
    dataSourceNote: "Public dataset snapshot; original level creator retained where present in archive metadata.",
  };

  const updated = await rest(
    "levels?level_id=eq." + id + "&status=eq.pending&level_data=is.null",
    {
      method: "PATCH",
      headers: { prefer: "return=representation" },
      body: JSON.stringify({ level_data: rawLevel, metadata_json: newMeta, last_checked_at: null, last_error: null }),
    }
  );

  if (!Array.isArray(updated) || updated.length !== 1) {
    console.log("SKIP " + id + ": record changed concurrently; no overwrite was made.");
    skipped++;
    continue;
  }
  console.log("IMPORTED " + id + " " + String(source.level_name || existing.title || "") +
    " raw_length=" + rawLevel.length + " source=kuzheren/geometry-dash-retro-levels");
  imported++;
}

console.log("Retro dataset import finished: imported=" + imported + "; skipped=" + skipped + ".");
console.log("No Internet Archive uploads were attempted by this script.");
