import { readFile } from "node:fs/promises";

const exportData = JSON.parse(await readFile("migration/d1-export.json", "utf8"));
const rows = exportData.rows ?? [];
const sourceRows = rows.map((row) => {
  const metadata = typeof row.metadata_json === "string"
    ? JSON.parse(row.metadata_json || "{}")
    : (row.metadata_json ?? {});
  return {
    id: String(row.level_id),
    title: row.title ?? metadata.name ?? "",
    author: metadata.author ?? "unknown",
  };
});
const ids = [...new Set(sourceRows.map((row) => row.id))]
  .filter((id) => /^[0-9]+$/.test(id));

const hits = [];
for (let index = 0; index < ids.length; index += 100) {
  const batch = ids.slice(index, index + 100);
  const filter = `online_id IN [${batch.join(", ")}]`;
  const url = new URL("https://history.geometrydash.eu/api/v1/search/level/advanced/");
  url.searchParams.set("limit", String(batch.length));
  url.searchParams.set("filter", filter);
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": "GD-Level-Archive-read-only-index-audit/1.0",
    },
    signal: AbortSignal.timeout(60000),
  });
  const body = await response.text();
  console.log(`Batch ${Math.floor(index / 100) + 1}: HTTP ${response.status}, ${batch.length} IDs`);
  if (!response.ok) {
    console.error("API response:", body.slice(0, 2000));
    process.exit(1);
  }
  const parsed = JSON.parse(body);
  if (!Array.isArray(parsed.hits)) {
    console.error("Unexpected search response:", body.slice(0, 2000));
    process.exit(1);
  }
  hits.push(...parsed.hits);
}
const hitMap = new Map(hits.map((hit) => [String(hit.online_id), hit]));
const groups = {};
const available = [];
const unavailable = [];
const notFound = [];
for (const source of sourceRows) {
  const hit = hitMap.get(source.id);
  const group = groups[source.author] ??= { queued: 0, found: 0, public: 0, withData: 0, noData: 0 };
  group.queued++;
  if (!hit) {
    notFound.push(source.id);
    continue;
  }
  group.found++;
  if (hit.is_public === true) group.public++;
  if (hit.cache_level_string_available === true) {
    group.withData++;
    available.push({
      id: source.id,
      title: source.title,
      author: source.author,
      versions: hit.cache_available_versions ?? 0,
      public: hit.is_public === true,
      likes: hit.cache_likes ?? null,
    });
  } else {
    group.noData++;
    unavailable.push({ id: source.id, title: source.title, author: source.author, public: hit.is_public === true });
  }
}
console.log("Source rows:", sourceRows.length);
console.log("Unique queued IDs:", ids.length);
console.log("GDHistory matching IDs:", hits.length);
console.log("By creator:", JSON.stringify(groups, null, 2));
console.log("Playable public candidates:", available.filter(x => x.public).length);
console.log("Playable IDs by creator:", JSON.stringify(Object.fromEntries(
  Object.entries(groups).map(([author, counts]) => [author, counts.withData])
), null, 2));
console.log("Playable public IDs:", available.filter(x => x.public).map(x => x.id).join(","));
console.log("Unavailable matched count:", unavailable.length);
console.log("Not found count:", notFound.length);
console.log("Not found sample:", notFound.slice(0, 30).join(","));

const detailSample = ["77241646", "118249328", "11274262", "152321587"];
for (const id of detailSample) {
  const response = await fetch(`https://history.geometrydash.eu/api/v1/level/${id}/`, {
    headers: {
      accept: "application/json",
      "user-agent": "GD-Level-Archive-read-only-index-audit/1.0",
    },
    signal: AbortSignal.timeout(20000),
  });
  const body = await response.text();
  console.log(`Detail ${id}: HTTP ${response.status}`);
  if (response.ok) {
    const data = JSON.parse(body);
    const records = Array.isArray(data.records) ? data.records : [];
    console.log("Records:", JSON.stringify(records.map((record) => ({
      id: record.id,
      level_string_available: record.level_string_available,
      downloads: record.downloads,
      game_version: record.game_version,
    }))));
  } else {
    console.log("Detail response preview:", body.slice(0, 300));
  }
}
