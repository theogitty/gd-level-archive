import { readFile, writeFile } from "node:fs/promises";

const cataloguePath = "migration/gdhistory-needed-downloads.json";
const reportPath = "migration/gdhistory-refresh-requests.json";
const catalogue = JSON.parse(await readFile(cataloguePath, "utf8"));
const targets = Array.isArray(catalogue.unmatched) ? catalogue.unmatched : [];
if (!targets.length) {
  console.log("The live catalogue has no unmatched pending IDs to request.");
  process.exit(0);
}

const maxRequests = Math.max(1, Math.min(59, Number(process.env.MAX_GDHISTORY_QUEUE_REQUESTS || 1)));
const delayMs = Math.max(2000, Number(process.env.GDHISTORY_QUEUE_DELAY_MS || 2500));
let previous = { results: [] };
try { previous = JSON.parse(await readFile(reportPath, "utf8")); } catch {}
const previousById = new Map((previous.results || []).map((item) => [String(item.id), item]));
const terminalStates = new Set(["queued", "already_queued", "invalid_id"]);
const alreadyHandled = new Set(
  [...previousById.entries()]
    .filter(([, item]) => terminalStates.has(item.status))
    .map(([id]) => id)
);

const todo = targets.filter((item) => !alreadyHandled.has(String(item.id))).slice(0, maxRequests);
const results = [...(previous.results || [])];
console.log("GDHistory public priority-download queue: " + targets.length + " unmatched pending level(s).");
console.log("Submitting at most " + todo.length + " new request(s), spaced " + delayMs + " ms apart.");
console.log("This invokes GDHistory's own public 'Save level now' feature; it does not call Boomlings from this runner.");

let stopReason = null;
for (let index = 0; index < todo.length; index++) {
  const item = todo[index];
  const id = String(item.id);
  const url = "https://history.geometrydash.eu/api/v1/level/" + encodeURIComponent(id) + "/save/?" + Date.now();
  let outcome;
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": "GD-Level-Archive-priority-download-request/1.0 (+https://github.com/theogitty/gd-level-archive)",
      },
      signal: AbortSignal.timeout(20000),
    });
    const body = await response.text();
    let data = null;
    try { data = JSON.parse(body); } catch {}
    if (response.ok && data?.success === true) {
      outcome = { id, title: item.title, author: item.author, status: "queued", httpStatus: response.status };
    } else if (data?.fail_reason === 1) {
      outcome = { id, title: item.title, author: item.author, status: "already_queued", httpStatus: response.status };
    } else if (data?.fail_reason === 2) {
      outcome = { id, title: item.title, author: item.author, status: "invalid_id", httpStatus: response.status };
    } else {
      outcome = {
        id, title: item.title, author: item.author, status: "error",
        httpStatus: response.status,
        message: String(data?.error || body || "Unexpected response").slice(0, 300),
      };
      if (response.status === 429 || response.status >= 500) {
        stopReason = "GDHistory returned HTTP " + response.status + "; stopped to avoid repeatedly contacting the service.";
      }
    }
  } catch (error) {
    outcome = { id, title: item.title, author: item.author, status: "error", message: String(error?.message || error).slice(0, 300) };
    stopReason = "Request failed; stopped to avoid repeated requests.";
  }

  results.push(outcome);
  console.log("REQUEST_RESULT " + JSON.stringify(outcome));
  if (stopReason) break;
  if (index < todo.length - 1) await new Promise((resolve) => setTimeout(resolve, delayMs));
}

const counts = {
  queued: results.filter((item) => item.status === "queued").length,
  alreadyQueued: results.filter((item) => item.status === "already_queued").length,
  invalid: results.filter((item) => item.status === "invalid_id").length,
  errors: results.filter((item) => item.status === "error").length,
};
const doneIds = new Set(results.filter((item) => terminalStates.has(item.status)).map((item) => String(item.id)));
const remaining = targets.filter((item) => !doneIds.has(String(item.id))).length;
const report = {
  createdAt: previous.createdAt || new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  purpose: "One-time requests to GDHistory's public priority-download queue for pending IDs without currently indexed playable backups.",
  delayMs,
  targetCount: targets.length,
  counts,
  remaining,
  stopReason,
  results,
};
await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
console.log("SUMMARY " + JSON.stringify({ ...counts, remaining, stopReason }));
