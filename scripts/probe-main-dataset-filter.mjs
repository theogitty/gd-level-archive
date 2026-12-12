const ids = ["11274262", "11402965", "14880818", "28420508"];
const clauses = ids.map((id) => '"level_id"=' + id);
const url = new URL("https://datasets-server.huggingface.co/filter");
url.searchParams.set("dataset", "yusp48/geometry-dash-levels");
url.searchParams.set("config", "default");
url.searchParams.set("split", "train");
url.searchParams.set("where", clauses.join(" OR "));
url.searchParams.set("offset", "0");
url.searchParams.set("length", "100");
const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(60000) });
const body = await response.text();
console.log("HTTP", response.status);
if (!response.ok) {
  console.log(body.slice(0, 1000));
  process.exit(0);
}
const result = JSON.parse(body);
console.log("Rows returned:", result.rows?.length || 0, "total:", result.num_rows_total, "partial:", result.partial);
for (const item of result.rows || []) {
  const row = item.row || {};
  console.log("MATCH", JSON.stringify({
    id: String(row.level_id || ""),
    name: row.level_name || "",
    encodedStringLength: typeof row.level_string === "string" ? row.level_string.length : 0,
    truncated: item.truncated_cells || []
  }));
}
