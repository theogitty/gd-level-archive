// Read-only queue audit. Never selects the large playable level_data field.
const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error("Missing SUPABASE_URL or Supabase key.");

const headers = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  accept: "application/json",
};

async function read(path, options = {}) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(base + "/rest/v1/" + path, {
        ...options,
        headers: { ...headers, ...(options.headers || {}) },
        signal: AbortSignal.timeout(45000),
      });
      const body = await response.text();
      if (!response.ok) throw new Error("Supabase REST HTTP " + response.status + ": " + body.slice(0, 300));
      return body ? JSON.parse(body) : null;
    } catch (error) {
      lastError = error;
      if (attempt === 3) break;
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  }
  throw lastError;
}

const rows = [];
const seen = new Set();
for (let offset = 0; offset < 10000; offset += 500) {
  const params = new URLSearchParams({
    select: "level_id,title,metadata_json",
    status: "eq.pending",
    limit: "500",
  });
  const page = await read("levels?" + params, {
    headers: { "range-unit": "items", range: offset + "-" + (offset + 499) },
  });
  for (const row of page) {
    const id = String(row.level_id);
    if (seen.has(id)) throw new Error("Duplicate level ID across queue pages: " + id);
    seen.add(id);
    rows.push(row);
  }
  if (page.length < 500) break;
}
if (rows.length >= 10000) throw new Error("Queue reached configured pagination ceiling.");

const readyParams = new URLSearchParams({
  select: "level_id,title,metadata_json",
  status: "eq.pending",
  level_data: "not.is.null",
  limit: "1000",
});
const ready = await read("levels?" + readyParams);
const importedSources = {};
for (const row of ready) {
  const metadata = row.metadata_json && typeof row.metadata_json === "object" ? row.metadata_json : {};
  const source = String(metadata.dataSource || metadata.importSource || "other");
  importedSources[source] = (importedSources[source] || 0) + 1;
}
console.log("Read-only queue audit passed: " + rows.length + " pending rows; " + ready.length +
  " have imported full level data; " + (rows.length - ready.length) +
  " still need a permitted online source or local import.");
console.log("Imported data sources:", JSON.stringify(importedSources));
console.log("Ready level IDs:", ready.map((row) => String(row.level_id) + " " + String(row.title || "")).join(" | "));
