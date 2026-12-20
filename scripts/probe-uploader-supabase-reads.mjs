import { supabaseOffsetPage } from "./supabase-offset-pagination.mjs";

const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error("Missing Supabase connection settings.");

const headers = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  accept: "application/json",
};

async function test(label, params) {
  const url = params instanceof URL
    ? new URL(params.toString())
    : new URL("/rest/v1/levels?" + new URLSearchParams(params).toString(), base);
  const started = Date.now();
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(45000) });
  const body = await response.text();
  const elapsedMs = Date.now() - started;
  console.log("TEST " + label + " HTTP " + response.status + " elapsedMs=" + elapsedMs + " bytes=" + Buffer.byteLength(body));
  if (!response.ok) {
    console.log("ERROR " + label + " " + body.slice(0, 800));
    return null;
  }
  const rows = body ? JSON.parse(body) : [];
  console.log("ROWS " + label + " " + (Array.isArray(rows) ? rows.length : "non-array"));
  return rows;
}

const pending = await test("pending_ids_only", {
  select: "level_id",
  status: "eq.pending",
  limit: "600",
});

const pendingPageBase = new URL("/rest/v1/levels", base);
pendingPageBase.search = new URLSearchParams({
  select: "level_id",
  status: "eq.pending",
  order: "level_id.asc",
}).toString();
const pendingPage0 = await test("pending_offset_page_0", supabaseOffsetPage(pendingPageBase, 0, 1000));
const pendingPage1 = await test("pending_offset_page_1000", supabaseOffsetPage(pendingPageBase, 1000, 1000));
if (!Array.isArray(pendingPage0) || !Array.isArray(pendingPage1)) {
  throw new Error("Supabase offset pagination probe did not return arrays for both pages.");
}
const firstPageIds = new Set(pendingPage0.map((row) => String(row.level_id)));
const overlappingIds = pendingPage1.map((row) => String(row.level_id)).filter((id) => firstPageIds.has(id));
if (overlappingIds.length) {
  throw new Error("Supabase offset pagination returned overlapping rows across pages: " + overlappingIds.slice(0, 10).join(", "));
}
console.log("SUPABASE_OFFSET_PAGINATION_OK firstPage=" + pendingPage0.length +
  " secondPage=" + pendingPage1.length + " overlappingIds=" + overlappingIds.length);
const readyMetadata = await test("pending_with_data_metadata_only", {
  select: "level_id,last_checked_at,likes,submitted_at,title,metadata_json",
  status: "eq.pending",
  level_data: "not.is.null",
  order: "likes.desc.nullslast,submitted_at.asc",
  limit: "600",
});
const sampleId = Array.isArray(readyMetadata) && readyMetadata.length
  ? String(readyMetadata[0].level_id)
  : (Array.isArray(pending) && pending.length ? String(pending[0].level_id) : null);
if (sampleId) {
  const one = await test("one_level_data_row_" + sampleId, {
    select: "level_id,level_data,metadata_json",
    level_id: "eq." + sampleId,
    status: "eq.pending",
    limit: "1",
  });
  const dataLength = Array.isArray(one) && one[0] && typeof one[0].level_data === "string"
    ? one[0].level_data.length
    : 0;
  console.log("SAMPLE_DATA_LENGTH " + sampleId + " " + dataLength);
}
