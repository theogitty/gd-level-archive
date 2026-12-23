// Railway HTTP shell for bounded GDLA acquisition batches.
// No work starts automatically on boot. A private POST /run trigger is required.
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { runAcquisitionBatch } from "./worker.mjs";

const PORT = Number.parseInt(process.env.PORT || "3000", 10);
const TRIGGER_SECRET = String(process.env.GDLA_TRIGGER_SECRET || "").trim();
const MAX_TARGETED_RETRY_IDS = 50;
const MAX_TARGETED_LEVELS_PER_RUN = 50;
let running = false;
let currentJob = null;
let lastRun = null;

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error("PORT must be a valid TCP port.");

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""), "utf8");
  const b = Buffer.from(String(right || ""), "utf8");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store"
  });
  response.end(body);
}
async function readJsonBody(request, maxBytes = 4096) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("Request body is too large.");
    chunks.push(chunk);
  }
  if (!size) return {};
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Request body must be a JSON object.");
  return value;
}
function authorized(request) {
  return Boolean(TRIGGER_SECRET) && safeEqual(request.headers["x-gdla-trigger-token"], TRIGGER_SECRET);
}
function sanitizedRun(run) {
  if (!run) return null;
  return {
    id: run.id,
    status: run.status,
    startedAt: run.startedAt,
    completedAt: run.completedAt || null,
    options: run.options,
    result: run.result || null,
    error: run.error || null
  };
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", "http://localhost");

  if (request.method === "GET" && url.pathname === "/health") {
    sendJson(response, 200, {
      ok: true,
      service: "gdla-railway-acquisition-worker",
      uptimeSeconds: Math.floor(process.uptime()),
      running,
      adminTokenConfigured: Boolean(process.env.GDLA_ADMIN_TOKEN),
      triggerTokenConfigured: Boolean(TRIGGER_SECRET),
      persistentVolumeAttached: Boolean(process.env.RAILWAY_VOLUME_MOUNT_PATH),
      catalogueDiscoveryVersion: 2,
      catalogueDiscoverySurfaces: ["ranked-tabs", "search-filters", "daily-weekly-event", "lists", "gauntlets", "map-packs"],
      discoveryOnlySupported: true,
      boomlingsMinusOneDiagnosticsVersion: 1,
      boomlingsDownloadClientFieldsVersion: 1,
      targetedRetryVersion: 2,
      targetedRetryMaxIds: MAX_TARGETED_RETRY_IDS,
      targetedRetryMaxLevels: MAX_TARGETED_LEVELS_PER_RUN
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/status") {
    if (!authorized(request)) {
      sendJson(response, 401, { error: "A valid x-gdla-trigger-token header is required." });
      return;
    }
    sendJson(response, 200, {
      service: "gdla-railway-acquisition-worker",
      running,
      currentJob,
      lastRun: sanitizedRun(lastRun)
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/run") {
    if (!authorized(request)) {
      sendJson(response, 401, { error: "A valid x-gdla-trigger-token header is required." });
      return;
    }
    if (!process.env.GDLA_ADMIN_TOKEN) {
      sendJson(response, 503, { error: "GDLA_ADMIN_TOKEN is not configured in Railway variables." });
      return;
    }
    if (!process.env.RAILWAY_VOLUME_MOUNT_PATH) {
      sendJson(response, 503, { error: "Attach a Railway Volume before starting acquisition; persistent catalogue progress is required." });
      return;
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch (error) {
      sendJson(response, 400, { error: String(error.message || error) });
      return;
    }
    let retryIds = [];
    if (body.retryIds !== undefined) {
      if (!Array.isArray(body.retryIds) || body.retryIds.length < 1 ||
          body.retryIds.length > MAX_TARGETED_RETRY_IDS) {
        sendJson(response, 400, {
          error: "retryIds must be an array containing between 1 and " + MAX_TARGETED_RETRY_IDS + " positive numeric level IDs."
        });
        return;
      }
      retryIds = body.retryIds.map((value) => String(value ?? "").trim());
      if (retryIds.some((id) => !/^\d{1,12}$/.test(id) || id === "0")) {
        sendJson(response, 400, { error: "retryIds may contain only positive numeric level IDs." });
        return;
      }
      retryIds = [...new Set(retryIds)];
    }

    const maxLevels = Number(body.maxLevels ?? process.env.MAX_LEVELS_PER_RUN ?? 5);
    const discover = body.discover === undefined ? retryIds.length === 0 : body.discover;
    const discoveryOnly = body.discoveryOnly === true;
    const maxAllowedLevels = retryIds.length ? MAX_TARGETED_LEVELS_PER_RUN : 10;
    if (!Number.isSafeInteger(maxLevels) || maxLevels < 1 || maxLevels > maxAllowedLevels) {
      sendJson(response, 400, {
        error: retryIds.length
          ? "Targeted maxLevels must be an integer from 1 to " + MAX_TARGETED_LEVELS_PER_RUN + "."
          : "maxLevels must be an integer from 1 to 10 unless retryIds are supplied."
      });
      return;
    }
    if (typeof discover !== "boolean") {
      sendJson(response, 400, { error: "discover must be a boolean." });
      return;
    }
    if (body.discoveryOnly !== undefined && typeof body.discoveryOnly !== "boolean") {
      sendJson(response, 400, { error: "discoveryOnly must be a boolean." });
      return;
    }
    if (retryIds.length && discoveryOnly) {
      sendJson(response, 400, { error: "Targeted retry and discovery-only mode cannot be combined." });
      return;
    }
    if (discoveryOnly && !discover) {
      sendJson(response, 400, { error: "discoveryOnly requires discover=true." });
      return;
    }
    if (running) {
      sendJson(response, 202, {
        accepted: false,
        running: true,
        message: "An acquisition batch is already running; no second batch was started.",
        jobId: currentJob
      });
      return;
    }

    const jobId = new Date().toISOString();
    const options = { maxLevels, discover, discoveryOnly, ...(retryIds.length ? { retryIds } : {}) };
    running = true;
    currentJob = jobId;
    lastRun = { id: jobId, status: "running", startedAt: jobId, options };
    console.log("GDLA_ACQUISITION_START " + JSON.stringify({ jobId, options }));

    void runAcquisitionBatch(options)
      .then((result) => {
        lastRun = { id: jobId, status: "completed", startedAt: jobId, completedAt: new Date().toISOString(), options, result };
        console.log("GDLA_ACQUISITION_FINISHED " + JSON.stringify({ jobId, result }));
      })
      .catch((error) => {
        const message = String(error?.stack || error).slice(0, 1200);
        lastRun = { id: jobId, status: "failed", startedAt: jobId, completedAt: new Date().toISOString(), options, error: message };
        console.error("GDLA_ACQUISITION_FAILED " + JSON.stringify({ jobId, error: message }));
      })
      .finally(() => {
        running = false;
        currentJob = null;
      });

    sendJson(response, 202, {
      accepted: true,
      running: true,
      jobId,
      options,
      message: retryIds.length
        ? "Targeted acquisition batch accepted. Missing IDs receive a safe pending placeholder; archived or already-playable rows are skipped. Inspect per-ID eligibility in the result."
        : "Acquisition batch accepted. Inspect Railway logs or authenticated GET /status for its result."
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/") {
    sendJson(response, 200, {
      service: "gdla-railway-acquisition-worker",
      purpose: "Authenticated, bounded GDLA acquisition batches.",
      endpoints: { health: "/health", status: "/status", run: "POST /run" },
      note: "No acquisition begins automatically on service startup."
    });
    return;
  }
  sendJson(response, 404, { error: "Not found. Available routes: /, /health, authenticated /status, authenticated POST /run." });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("GDLA_ACQUISITION_SERVER_LISTENING " + JSON.stringify({
    port: PORT,
    adminTokenConfigured: Boolean(process.env.GDLA_ADMIN_TOKEN),
    triggerTokenConfigured: Boolean(TRIGGER_SECRET),
    persistentVolumeAttached: Boolean(process.env.RAILWAY_VOLUME_MOUNT_PATH)
  }));
});
function shutdown(signal) {
  console.log("GDLA_ACQUISITION_SHUTDOWN " + signal);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
