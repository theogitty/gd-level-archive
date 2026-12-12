const ids = ["77240636", "77241646", "11274262", "118249328"];
const filter = `online_id IN [${ids.join(", ")}]`;
const url = new URL("https://history.geometrydash.eu/api/v1/search/level/advanced/");
url.searchParams.set("limit", "20");
url.searchParams.set("filter", filter);

const response = await fetch(url, {
  headers: {
    accept: "application/json",
    "user-agent": "GD-Level-Archive-read-only-probe/1.0",
  },
  signal: AbortSignal.timeout(20000),
});

const body = await response.text();
console.log("HTTP status:", response.status);
console.log("Content type:", response.headers.get("content-type"));
console.log("Response preview:", body.slice(0, 3000));

if (!response.ok) process.exitCode = 1;
else {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    console.error("API did not return valid JSON.");
    process.exitCode = 1;
  }
  if (parsed) {
    const hits = Array.isArray(parsed.hits) ? parsed.hits : [];
    console.log("Matched IDs:", JSON.stringify(hits.map((hit) => ({
      online_id: hit.online_id,
      name: hit.cache_level_name,
      author: hit.cache_username,
      has_level_data: hit.cache_level_string_available,
      available_versions: hit.cache_available_versions,
    })), null, 2));
    console.log("Estimated total:", parsed.estimatedTotalHits ?? parsed.totalHits ?? null);
  }
}

