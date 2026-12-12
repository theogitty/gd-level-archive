// Resolve browser download links for GDHistory-indexed public cached strings.
// Safe scope: current pending rows without data -> search index -> public records
// only (no deleted, unpublished, or needs-updating records). One record request
// per 1.25s. No .gdlvl downloads and no Supabase/IA writes.
import { writeFile } from "node:fs/promises";

const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error("Missing Supabase connection.");
const headers = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  accept: "application/json",
};

async function read(path) {
  const response = await fetch(base + "/rest/v1/" + path, { headers, signal: AbortSignal.timeout(60000) });
  const body = await response.text();
  if (!response.ok) throw new Error("Supabase REST HTTP " + response.status + ": " + body.slice(0, 300));
  return body ? JSON.parse(body) : [];
}

const pending = await read("levels?select=level_id,title&status=eq.pending&level_data=is.null&limit=1000");
const titles = new Map(pending.map((x) => [String(x.level_id), String(x.title || "")]));
const ids = [...titles.keys()].filter((id) => /^\d+$/.test(id));
console.log("Pending IDs needing full data:", ids.length);

const indexed = new Map();
for (let offset = 0; offset < ids.length; offset += 75) {
  const batch = ids.slice(offset, offset + 75);
  const params = new URLSearchParams({
    limit: "1000",
    filter: "online_id IN [" + batch.join(", ") + "] AND cache_search_available = true",
    sort: "online_id:asc",
  });
  const response = await fetch("https://history.geometrydash.eu/api/v1/search/level/advanced/?" + params, {
    headers: {
      accept: "application/json",
      "user-agent": "GDLevelArchive-public-record-link-audit/1.0 (+https://github.com/theogitty/gd-level-archive)",
    },
    signal: AbortSignal.timeout(30000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error("GDHistory index HTTP " + response.status + ": " + body.slice(0, 300));
  const result = JSON.parse(body);
  if (!Array.isArray(result.hits)) throw new Error("GDHistory index response missing hits.");
  for (const hit of result.hits) {
    const id = String(hit.online_id || "");
    if (!batch.includes(id)) continue;
    if (hit.is_public !== true || hit.cache_level_string_available !== true || hit.is_deleted === true || hit.cache_needs_updating === true) continue;
    indexed.set(id, {
      id,
      name: String(hit.cache_level_name || titles.get(id) || ""),
      creator: String(hit.cache_username || ""),
      versions: Number(hit.cache_available_versions || 0),
    });
  }
  console.log("Index batch " + (Math.floor(offset / 75) + 1) + "/" + Math.ceil(ids.length / 75) + ": " + result.hits.length + " hits.");
  if (offset + 75 < ids.length) await new Promise((resolve) => setTimeout(resolve, 1000));
}

const candidates = [...indexed.values()].sort((a,b) => Number(a.id) - Number(b.id));
console.log("Public cached-string records requiring public record-ID validation:", candidates.length);
const resolved = [];
const failed = [];
for (let i = 0; i < candidates.length; i++) {
  const candidate = candidates[i];
  try {
    const response = await fetch("https://history.geometrydash.eu/api/v1/level/" +
      encodeURIComponent(candidate.id) + "/record/", {
        headers: {
          accept: "application/json",
          "user-agent": "GDLevelArchive-public-record-link-audit/1.0 (+https://github.com/theogitty/gd-level-archive)",
        },
        signal: AbortSignal.timeout(25000),
      });
    const body = await response.text();
    if (!response.ok) throw new Error("HTTP " + response.status + ": " + body.slice(0, 160));
    const record = JSON.parse(body);
    if (record.cache_is_public === true && record.level_string_available === true &&
        /^\d+$/.test(String(record.id || ""))) {
      const item = {
        id: candidate.id,
        name: candidate.name,
        creator: candidate.creator,
        recordId: String(record.id),
        versions: candidate.versions,
        url: "https://history.geometrydash.eu/level/" + candidate.id + "/" + record.id + "/download/gdlvl/",
      };
      resolved.push(item);
      console.log("BROWSER_LINK " + JSON.stringify(item));
    } else {
      console.log("NO_PUBLIC_RECORD " + candidate.id + " " + String(record.cache_is_public) + " " + String(record.level_string_available));
    }
  } catch (error) {
    failed.push({ id: candidate.id, error: String(error?.message || error).slice(0, 180) });
    console.log("RECORD_CHECK_FAILED " + candidate.id + " " + String(error?.message || error).slice(0, 180));
  }
  if (i + 1 < candidates.length) await new Promise((resolve) => setTimeout(resolve, 1250));
}

const md = [
  "# GDHistory browser download candidates",
  "",
  "These links were resolved from the public GDHistory search index and checked against the public record endpoint. They are browser-download candidates, not verified successful downloads.",
  "",
  "| Level | ID | Creator | Download |",
  "|---|---:|---|---|",
  ...resolved.map((x) => "| " + x.name.replaceAll("|","/") + " | " + x.id + " | " + x.creator.replaceAll("|","/") + " | [Download .gdlvl](" + x.url + ") |"),
  "",
  "Record checks failed or timed out: " + failed.length + ".",
].join("\n") + "\n";

await writeFile("gdhistory-pending-download-candidates.md", md);
await writeFile("gdhistory-pending-download-candidates.json", JSON.stringify({ checked: candidates.length, resolved, failed }, null, 2) + "\n");
if (process.env.GITHUB_STEP_SUMMARY) {
  await writeFile(process.env.GITHUB_STEP_SUMMARY, md + "\nResolved: " + resolved.length + "; failed record checks: " + failed.length + ".\n");
}
console.log("GDHistory public record link audit complete: candidates=" + candidates.length +
  "; resolved_browser_links=" + resolved.length + "; failed_record_checks=" + failed.length + ".");
console.log("No level files were downloaded. No Supabase or Internet Archive records were changed.");
