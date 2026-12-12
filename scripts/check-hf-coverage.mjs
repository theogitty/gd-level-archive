// Read-only coverage check against a public Hugging Face Geometry Dash dataset.
// This script never imports level data or uploads anything.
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
    url.searchParams.set("limit", "1000");
    const response = await fetch(url, {
      headers: { ...headers, "range-unit": "items", range: offset + "-" + (offset + 999) },
    });
    const text = await response.text();
    if (!response.ok) throw new Error("Supabase queue read failed with HTTP " + response.status + ": " + text.slice(0, 300));
    const page = text ? JSON.parse(text) : [];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

async function queryHuggingFace(ids) {
  const clauses = ids.map((id) => '"level_id"=' + id);
  const url = new URL("https://datasets-server.huggingface.co/filter");
  url.searchParams.set("dataset", "yusp48/geometry-dash-levels");
  url.searchParams.set("config", "default");
  url.searchParams.set("split", "train");
  url.searchParams.set("where", clauses.length === 1 ? clauses[0] : "(" + clauses.join(" OR ") + ")");
  url.searchParams.set("offset", "0");
  url.searchParams.set("length", "100");

  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(60000) });
      const body = await response.text();
      if (!response.ok) throw new Error("Hugging Face filter returned HTTP " + response.status + ": " + body.slice(0, 450));
      const data = JSON.parse(body);
      if (!Array.isArray(data.rows)) throw new Error("Hugging Face filter response did not contain rows.");
      return data;
    } catch (error) {
      lastError = error;
      if (attempt === 3) break;
      await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
  throw lastError;
}

const pending = await readPending();
const ids = pending.map((row) => String(row.level_id)).filter((id) => /^\d+$/.test(id));
console.log("Pending queue rows:", pending.length);
console.log("Checking", ids.length, "IDs against yusp48/geometry-dash-levels (default/train).");

const found = new Map();
let partialAny = false;
let totalMatches = 0;
const batchSize = 100;
for (let offset = 0; offset < ids.length; offset += batchSize) {
  const batch = ids.slice(offset, offset + batchSize);
  const data = await queryHuggingFace(batch);
  partialAny ||= Boolean(data.partial);
  totalMatches += Number(data.num_rows_total || 0);
  for (const item of data.rows) {
    const row = item && item.row;
    if (!row) continue;
    const id = String(row.level_id ?? "");
    const levelString = typeof row.level_string === "string" ? row.level_string : "";
    if (!ids.includes(id) || !levelString || (Array.isArray(item.truncated_cells) && item.truncated_cells.length > 0)) continue;
    found.set(id, {
      id,
      name: String(row.level_name || ""),
      encodedLevelStringLength: levelString.length,
      likes: Number(row.likes || 0),
      stars: Number(row.stars || 0),
      uploadDate: String(row.upload_date || ""),
    });
  }
  if ((offset / batchSize) % 5 === 0) {
    console.log("Checked", Math.min(offset + batchSize, ids.length), "of", ids.length, "queue IDs.");
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

console.log("Dataset index partial:", partialAny ? "YES — results cover only a partial dataset index" : "NO");
console.log("Rows matched by ID:", totalMatches);
console.log("Usable matches with a level string:", found.size);
for (const item of found.values()) {
  console.log("MATCH", JSON.stringify(item));
}
console.log("Coverage audit complete. No database rows were changed and no level data was imported.");
