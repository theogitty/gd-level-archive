const dataset = "yusp48/geometry-dash-levels";
const url = new URL("https://datasets-server.huggingface.co/rows");
url.searchParams.set("dataset", dataset);
url.searchParams.set("config", "default");
url.searchParams.set("split", "train");
url.searchParams.set("offset", "0");
url.searchParams.set("length", "2");
const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(60000) });
const body = await response.text();
console.log("HTTP", response.status);
if (!response.ok) {
  console.log(body.slice(0, 1000));
  process.exit(0);
}
const result = JSON.parse(body);
console.log("num_rows_total:", result.num_rows_total, "partial:", result.partial, "rows:", result.rows?.length || 0);
for (const item of result.rows || []) {
  const row = item.row || {};
  console.log("ROW", JSON.stringify({
    row_idx: item.row_idx,
    id: String(row.level_id || ""),
    name: row.level_name || "",
    encodedStringLength: typeof row.level_string === "string" ? row.level_string.length : 0,
    prefix: String(row.level_string || "").slice(0, 16),
    truncated: item.truncated_cells || []
  }));
}
