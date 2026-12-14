// Remove only levels whose Internet Archive .gdlvl upload was verified at least six hours ago.
// The Internet Archive item remains the permanent copy; pending rows and failed uploads are untouched.
const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) {
  throw new Error("Missing SUPABASE_URL or SUPABASE_SECRET_KEY.");
}

const headers = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  accept: "application/json",
};

async function request(path, options = {}) {
  const response = await fetch(base.replace(/\/+$/, "") + "/rest/v1/" + path, {
    ...options,
    headers: { ...headers, ...(options.headers || {}) },
    signal: AbortSignal.timeout(30000),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error("Supabase REST " + response.status + ": " + body.slice(0, 400));
  }
  if (!body) return [];
  try {
    return JSON.parse(body);
  } catch {
    throw new Error("Supabase returned invalid JSON during archive cleanup.");
  }
}

const cutoff = Date.now() - 6 * 60 * 60 * 1000;
const batchSize = 500;
let removed = 0;

for (let batchNumber = 0; batchNumber < 1000; batchNumber++) {
  const selection = new URLSearchParams({
    select: "level_id",
    status: "eq.uploaded",
    archived_at: "lt." + cutoff,
    order: "archived_at.asc",
    limit: String(batchSize),
  });
  const rows = await request("levels?" + selection.toString());
  if (!Array.isArray(rows) || rows.length === 0) break;

  const ids = rows
    .map((row) => String(row.level_id || ""))
    .filter((id) => /^[0-9]{1,12}$/.test(id));
  if (ids.length === 0) break;

  const deletion = new URLSearchParams({
    status: "eq.uploaded",
    archived_at: "lt." + cutoff,
    level_id: "in.(" + ids.join(",") + ")",
    select: "level_id",
  });
  const deleted = await request("levels?" + deletion.toString(), {
    method: "DELETE",
    headers: { prefer: "return=representation" },
  });
  const count = Array.isArray(deleted) ? deleted.length : 0;
  removed += count;
  console.log("Deleted " + count + " expired uploaded row(s); " + removed + " removed so far.");

  if (count === 0) break;
  if (ids.length < batchSize) break;
}

console.log("Archive database cleanup complete. Removed " + removed + " row(s) archived before " + new Date(cutoff).toISOString() + ".");
