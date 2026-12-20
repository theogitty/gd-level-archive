// Read-only coverage check against public Geometry Dash metadata snapshots.
// Uses the small metadata-only JSONL files, not the 62.8 GB full-data dataset.
// This script never imports level data or uploads anything.
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { supabaseOffsetPage } from "./supabase-offset-pagination.mjs";

const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error("Missing SUPABASE_URL or Supabase secret key.");

const headers = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  accept: "application/json",
};

async function readPending() {
  const rows = [];
  for (let offset = 0; offset < 10000; offset += 1000) {
    const url = new URL(base + "/rest/v1/levels");
    url.searchParams.set("select", "level_id,title");
    url.searchParams.set("status", "eq.pending");
    url.searchParams.set("order", "level_id.asc");
    const pageUrl = supabaseOffsetPage(url, offset, 1000);
    const response = await fetch(pageUrl, {
      headers,
      signal: AbortSignal.timeout(30000),
    });
    const text = await response.text();
    if (!response.ok) throw new Error("Supabase queue read failed with HTTP " + response.status + ": " + text.slice(0, 300));
    const page = text ? JSON.parse(text) : [];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}


async function auditRetroDataset(pending) {
  const ids = pending.map((row) => String(row.level_id)).filter((id) => /^\d+$/.test(id) && Number(id) < 11000000);
  console.log("Checking", ids.length, "older queue IDs against kuzheren/geometry-dash-retro-levels.");
  if (!ids.length) return;
  const clauses = ids.map((id) => '"level_id"=' + id);
  const url = new URL("https://datasets-server.huggingface.co/filter");
  url.searchParams.set("dataset", "kuzheren/geometry-dash-retro-levels");
  url.searchParams.set("config", "default");
  url.searchParams.set("split", "train");
  url.searchParams.set("where", clauses.length === 1 ? clauses[0] : "(" + clauses.join(" OR ") + ")");
  url.searchParams.set("offset", "0");
  url.searchParams.set("length", "100");
  let lastError;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(60000) });
      const body = await response.text();
      if (!response.ok) throw new Error("Retro dataset filter returned HTTP " + response.status + ": " + body.slice(0, 400));
      const data = JSON.parse(body);
      if (!Array.isArray(data.rows)) throw new Error("Retro dataset filter response did not contain rows.");
      let usable = 0;
      for (const item of data.rows) {
        const row = item && item.row;
        const id = String(row?.level_id ?? "");
        const levelString = typeof row?.level_string === "string" ? row.level_string : "";
        if (!ids.includes(id) || levelString.length < 20 || (Array.isArray(item.truncated_cells) && item.truncated_cells.includes("level_string"))) continue;
        usable++;
        console.log("RETRO_FULL_DATA_MATCH", JSON.stringify({ id, name: String(row.level_name || ""), levelStringLength: levelString.length }));
      }
      console.log("Retro dataset usable full-data matches:", usable, "of", ids.length);
      return;
    } catch (error) {
      lastError = error;
      const message = String(error);
      if (!message.includes("HTTP 503") || attempt === 4) break;
      await new Promise((resolve) => setTimeout(resolve, 15000 * (attempt + 1)));
    }
  }
  console.log("Retro dataset query unavailable:", String(lastError?.message || lastError));
}

async function scanJsonl(url, label, wanted, found) {
  console.log("Downloading metadata snapshot:", label);
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12 * 60 * 1000) });
  if (!response.ok || !response.body) {
    const text = response.body ? await response.text() : "";
    throw new Error(label + " download failed with HTTP " + response.status + ": " + text.slice(0, 300));
  }
  const input = Readable.fromWeb(response.body);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let scanned = 0;
  for await (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    scanned++;
    const id = String(row.level_id ?? row.id ?? "");
    if (!wanted.has(id)) continue;
    const existing = found.get(id);
    const match = {
      id,
      name: String(row.level_name || row.name || ""),
      likes: Number(row.likes || 0),
      downloads: Number(row.downloads || 0),
      stars: Number(row.stars || 0),
      featureScore: Number(row.feature_score || 0),
      uploadDate: String(row.upload_date || ""),
      playerId: String(row.player_id || ""),
    };
    if (existing) existing.sources.push(label);
    else found.set(id, { ...match, sources: [label] });
  }
  console.log("Scanned", scanned.toLocaleString("en-US"), "metadata rows from", label, ".");
}

const pending = await readPending();
const wanted = new Set(pending.map((row) => String(row.level_id)));
const found = new Map();
console.log("Pending queue rows:", pending.length);

await scanJsonl(
  "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2024_300k_nodata/2024_300k_nodata.jsonl",
  "2024_300k_nodata",
  wanted,
  found,
);
await scanJsonl(
  "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2026_50k_rated_nodata/2026_50k_rated_nodata.jsonl",
  "2026_50k_rated_nodata",
  wanted,
  found,
);

console.log("Pending IDs found in metadata snapshots:", found.size, "of", pending.length);
console.log("IDs not present in these snapshots:", pending.length - found.size);
for (const match of found.values()) console.log("METADATA_MATCH", JSON.stringify(match));
await auditRetroDataset(pending);
console.log("This was a read-only audit. No Supabase rows were changed and nothing was uploaded to Internet Archive.");
