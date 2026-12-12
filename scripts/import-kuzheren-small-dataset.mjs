// Check a small public 327-record Geometry Dash dataset for missing queue IDs.
// Accepts raw level strings or the documented urlsafe-base64(gzip(...)) form.
// Patches only existing pending records with NULL level_data; no IA uploads.
import { gunzipSync } from "node:zlib";

const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error("Missing Supabase connection.");

const headers = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  "content-type": "application/json",
};
async function rest(path, options = {}) {
  const response = await fetch(base + "/rest/v1/" + path, {
    ...options,
    headers: { ...headers, ...(options.headers || {}) },
    signal: AbortSignal.timeout(60000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error("Supabase REST HTTP " + response.status + ": " + body.slice(0, 300));
  return body ? JSON.parse(body) : null;
}

const pending = await rest("levels?select=level_id,status,title,metadata_json&status=eq.pending&limit=1000");
const ready = await rest("levels?select=level_id&status=eq.pending&level_data=not.is.null&limit=1000");
const readyIds = new Set((ready || []).map((row) => String(row.level_id)));
const target = new Map((pending || [])
  .filter((row) => !readyIds.has(String(row.level_id)))
  .map((row) => [String(row.level_id), row]));
console.log("Pending queue records still lacking data:", target.size);

let totalRows = null, imported = 0, skipped = 0;
for (let offset = 0; offset < 1000; offset += 100) {
  const url = new URL("https://datasets-server.huggingface.co/rows");
  url.searchParams.set("dataset", "kuzheren/geometry-dash-levels");
  url.searchParams.set("config", "default");
  url.searchParams.set("split", "train");
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("length", "100");

  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(120000) });
  const body = await response.text();
  if (!response.ok) throw new Error("Small dataset rows HTTP " + response.status + ": " + body.slice(0, 350));
  const result = JSON.parse(body);
  if (!Array.isArray(result.rows)) throw new Error("Small dataset response did not contain rows.");
  totalRows = Number(result.num_rows_total || totalRows || 0);

  for (const item of result.rows) {
    const source = item?.row || {};
    const id = String(source.level_id ?? "");
    const old = target.get(id);
    if (!old) continue;

    if (Array.isArray(item.truncated_cells) && item.truncated_cells.includes("level_string")) {
      console.log("SKIP " + id + ": viewer truncated level_string.");
      skipped++;
      target.delete(id);
      continue;
    }

    let levelData = typeof source.level_string === "string" ? source.level_string : "";
    try {
      if (levelData.startsWith("H4sI")) {
        levelData = gunzipSync(Buffer.from(levelData, "base64url")).toString("utf8");
      }
    } catch (error) {
      console.log("SKIP " + id + ": compressed string could not be decoded: " + String(error).slice(0, 150));
      skipped++;
      target.delete(id);
      continue;
    }

    const size = Buffer.byteLength(levelData, "utf8");
    if (size < 20 || !levelData.includes(";") || !levelData.includes(",")) {
      console.log("SKIP " + id + ": no valid complete level string.");
      skipped++;
      target.delete(id);
      continue;
    }
    if (size > 16 * 1024 * 1024) {
      console.log("SKIP " + id + ": payload exceeds safe 16 MiB cap.");
      skipped++;
      target.delete(id);
      continue;
    }

    const oldMeta = old.metadata_json && typeof old.metadata_json === "object" ? old.metadata_json : {};
    const meta = {
      ...oldMeta,
      name: oldMeta.name || old.title || String(source.level_name || ""),
      description: oldMeta.description || String(source.description || ""),
      playerID: oldMeta.playerID || String(source.player_id || ""),
      difficulty: oldMeta.difficulty || (source.demon ? "demon" : (source.auto ? "auto" : "unrated")),
      stars: Number(oldMeta.stars ?? source.stars ?? 0),
      downloads: Number(oldMeta.downloads ?? source.downloads ?? 0),
      dataSource: "kuzheren/geometry-dash-levels",
      dataSourceNote: "Small public Geometry Dash level dataset; raw level string validated before import.",
    };

    const updated = await rest(
      "levels?level_id=eq." + encodeURIComponent(id) + "&status=eq.pending&level_data=is.null",
      {
        method: "PATCH",
        headers: { prefer: "return=representation" },
        body: JSON.stringify({ level_data: levelData, metadata_json: meta, last_checked_at: null, last_error: null }),
      }
    );

    target.delete(id);
    if (Array.isArray(updated) && updated.length === 1) {
      imported++;
      console.log("IMPORTED " + id + " " + String(source.level_name || old.title || "") + " raw_bytes=" + size);
    } else {
      skipped++;
      console.log("SKIP " + id + ": row changed concurrently; did not overwrite.");
    }
  }

  if (result.rows.length < 100) break;
  await new Promise((resolve) => setTimeout(resolve, 750));
}
console.log("Small dataset scan finished: source_rows=" + totalRows + "; imported=" + imported +
  "; skipped=" + skipped + "; unmatched_queue_ids=" + target.size + ".");
console.log("No Internet Archive uploads attempted.");
