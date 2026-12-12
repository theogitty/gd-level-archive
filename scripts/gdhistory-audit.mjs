import { appendFile, writeFile } from "node:fs/promises";

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !supabaseKey) {
  throw new Error("Missing SUPABASE_URL or SUPABASE_SECRET_KEY.");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const supabaseHeaders = {
  apikey: supabaseKey,
  authorization: `Bearer ${supabaseKey}`,
  accept: "application/json",
};

async function readPending() {
  const url = new URL("/rest/v1/levels", supabaseUrl);
  url.searchParams.set("select", "level_id,title");
  url.searchParams.set("status", "eq.pending");
  url.searchParams.set("order", "level_id.asc");
  url.searchParams.set("limit", "1000");
  const response = await fetch(url, { headers: supabaseHeaders, signal: AbortSignal.timeout(20000) });
  const body = await response.text();
  if (!response.ok) throw new Error(`Supabase returned HTTP ${response.status}: ${body.slice(0, 300)}`);
  const rows = JSON.parse(body);
  if (!Array.isArray(rows)) throw new Error("Supabase pending-level response was not an array.");
  return rows;
}

async function getHistoryLevel(id) {
  const url = `https://history.geometrydash.eu/api/v1/level/${encodeURIComponent(id)}/`;
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { accept: "application/json", "user-agent": "GD-Level-Archive-coverage-audit/1.0" },
        signal: AbortSignal.timeout(20000),
      });
      if (response.status === 404) return { status: "not_found_or_not_public" };
      if (response.status === 429 || response.status >= 500) {
        const retryAfter = Number(response.headers.get("retry-after")) * 1000;
        await response.body?.cancel();
        await sleep(Math.max(retryAfter || 0, 2000 * (attempt + 1)));
        continue;
      }
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 180);
        return { status: `http_${response.status}`, detail };
      }
      const payload = await response.json();
      if (payload?.success === false) return { status: "not_found_or_not_public" };
      const records = Array.isArray(payload?.records) ? payload.records : [];
      const dataRecords = records.filter((record) => record?.level_string_available === true);
      const publicDataRecords = dataRecords.filter((record) => record?.cache_is_public === true && Number.isInteger(Number(record.id)));
      const candidates = publicDataRecords
        .map((record) => Number(record.id))
        .sort((a, b) => b - a);
      return {
        status: publicDataRecords.length ? "public_level_data_available"
          : dataRecords.length ? "data_present_but_not_public"
          : records.length ? "metadata_only"
          : "no_records",
        recordCount: records.length,
        dataRecordCount: dataRecords.length,
        publicDataRecordIds: candidates,
      };
    } catch (error) {
      lastError = error;
      await sleep(1500 * (attempt + 1));
    }
  }
  return { status: "request_error", detail: String(lastError?.message || lastError || "Unknown error").slice(0, 180) };
}

const pending = await readPending();
console.log(`Checking ${pending.length} pending level IDs against the public GDHistory API (one request per second).`);

const results = [];
let lastRequestAt = 0;
for (let index = 0; index < pending.length; index++) {
  const row = pending[index];
  const elapsed = Date.now() - lastRequestAt;
  if (lastRequestAt && elapsed < 1000) await sleep(1000 - elapsed);
  lastRequestAt = Date.now();
  const result = await getHistoryLevel(String(row.level_id));
  results.push({
    level_id: String(row.level_id),
    title: row.title || null,
    ...result,
  });
  if ((index + 1) % 25 === 0 || index + 1 === pending.length) {
    console.log(`Checked ${index + 1}/${pending.length}`);
  }
}

const counts = results.reduce((summary, row) => {
  summary[row.status] = (summary[row.status] || 0) + 1;
  return summary;
}, {});
const available = results.filter((row) => row.status === "public_level_data_available").length;
const report = {
  source: "GDHistory public API",
  checkedAt: new Date().toISOString(),
  checkedCount: results.length,
  counts,
  results,
};

await writeFile("gdhistory-coverage.json", JSON.stringify(report, null, 2));
const table = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))
  .map(([status, count]) => `| ${status} | ${count} |`).join("\n");
const summary = [
  "## GDHistory public coverage audit",
  "",
  `Checked **${results.length}** pending IDs. **${available}** have at least one publicly marked record with level data.`,
  "",
  "| Result | Levels |",
  "|---|---:|",
  table || "| No results | 0 |",
  "",
  "This was a metadata-only audit. It did not download level files, upload to Internet Archive, or contact Boomlings / gdproxy.net.",
  "",
  "Full per-ID report is available in the `gdhistory-coverage` workflow artifact.",
].join("\n");
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
}
console.log(JSON.stringify({ checked: results.length, publicLevelDataAvailable: available, counts }, null, 2));
