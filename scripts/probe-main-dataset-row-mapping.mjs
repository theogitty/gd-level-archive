import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { gunzipSync } from "node:zlib";
import { supabaseOffsetPage } from "./supabase-offset-pagination.mjs";

const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error("Missing Supabase connection.");

const headers = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
};

const pending = [];
for (let offset = 0; offset < 10000; offset += 1000) {
  const url = new URL(base + "/rest/v1/levels");
  url.searchParams.set("select", "level_id");
  url.searchParams.set("status", "eq.pending");
  url.searchParams.set("order", "level_id.asc");
  const pageUrl = supabaseOffsetPage(url, offset, 1000);
  const response = await fetch(pageUrl, {
    headers,
    signal: AbortSignal.timeout(30000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error("Supabase queue read HTTP " + response.status + ": " + body.slice(0, 300));
  const page = body ? JSON.parse(body) : [];
  pending.push(...page);
  if (page.length < 1000) break;
}
const wanted = new Set(pending.map((row) => String(row.level_id)));
const found = new Map();
const url = "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/2024_300k_nodata/2024_300k_nodata.jsonl";
const response = await fetch(url, { signal: AbortSignal.timeout(300000) });
if (!response.ok || !response.body) throw new Error("Metadata snapshot HTTP " + response.status);
const lines = createInterface({ input: Readable.fromWeb(response.body), crlfDelay: Infinity });
let rowIndex = 0;
for await (const line of lines) {
  if (!line.trim()) continue;
  let row;
  try { row = JSON.parse(line); } catch { rowIndex++; continue; }
  if (rowIndex < 2) console.log("NODATA_FIRST", rowIndex, String(row.level_id), String(row.level_name || ""));
  const id = String(row.level_id ?? "");
  if (wanted.has(id)) found.set(id, { id, rowIndex, name: String(row.level_name || "") });
  rowIndex++;
}
console.log("Metadata rows scanned:", rowIndex, "queue IDs found:", found.size);
const sample = [...found.values()].filter((row) => row.rowIndex < 19683).slice(0, 12);
console.log("Queue IDs within the exposed first 19,683 rows:", [...found.values()].filter((row) => row.rowIndex < 19683).length);
for (const item of sample) {
  const rowsUrl = new URL("https://datasets-server.huggingface.co/rows");
  rowsUrl.searchParams.set("dataset", "yusp48/geometry-dash-levels");
  rowsUrl.searchParams.set("config", "default");
  rowsUrl.searchParams.set("split", "train");
  rowsUrl.searchParams.set("offset", String(item.rowIndex));
  rowsUrl.searchParams.set("length", "1");
  const rowResponse = await fetch(rowsUrl, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(60000) });
  const rowBody = await rowResponse.text();
  if (!rowResponse.ok) {
    console.log("ROW_LOOKUP_FAILED", item.id, rowResponse.status, rowBody.slice(0, 180));
    continue;
  }
  const data = JSON.parse(rowBody);
  const result = data.rows?.[0];
  const row = result?.row || {};
  const levelString = typeof row.level_string === "string" ? row.level_string : "";
  let rawLength = 0;
  let decodeOk = false;
  try {
    const raw = gunzipSync(Buffer.from(levelString, "base64url")).toString("utf8");
    rawLength = raw.length;
    decodeOk = raw.length > 20 && raw.includes(";") && raw.includes(",");
  } catch {}
  console.log("ROW_LOOKUP", JSON.stringify({
    requested: item.id,
    expectedIndex: item.rowIndex,
    returnedIndex: result?.row_idx,
    returnedId: String(row.level_id ?? ""),
    name: row.level_name || "",
    encodedLength: levelString.length,
    prefix: levelString.slice(0, 16),
    rawLength,
    decodeOk,
    truncated: result?.truncated_cells || [],
    partial: data.partial,
    totalRows: data.num_rows_total,
  }));
}
console.log("Read-only row mapping test complete. No database rows were changed.");
