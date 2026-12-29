// GDLA home worker: optional local metadata-job processing plus Archive diagnostics
// and the existing guarded hourly uploader. Requires Node.js 22; no third-party packages.
import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const WORKER_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(WORKER_DIR, "..");
const LOG_DIR = join(WORKER_DIR, "logs");
const DATA_DIR = join(WORKER_DIR, "data");
const LOCK_PATH = join(DATA_DIR, "home-worker.lock");
const HEARTBEAT_PATH = join(DATA_DIR, "heartbeat.json");
const PAGE_SIZE = 1000;
const MAX_PENDING_ROWS = 10000;
const RETRY_COOLDOWN_MS = 6 * 60 * 60 * 1000;

let activeLogPath = "";
let uploadChild = null;
let lastLocalUploadHour = null;
let localLockOwned = false;

export function parseEnvText(source) {
  const values = {};
  for (const rawLine of String(source || "").split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice(7).trim();
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      try { value = JSON.parse(value); } catch { value = value.slice(1, -1); }
    } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1).replace(/\\'/g, "'");
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    values[key] = value;
  }
  return values;
}

export function parseBooleanFlag(value, fallback = false) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  if (typeof value === "boolean") return value;
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  throw new Error("Expected a boolean setting, received: " + String(value));
}

export function selectEligiblePending(rows, now = Date.now()) {
  const cutoff = Number(now) - RETRY_COOLDOWN_MS;
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => !row.last_checked_at || Number(row.last_checked_at) <= cutoff)
    .sort((a, b) =>
      Number(a.last_checked_at || 0) - Number(b.last_checked_at || 0) ||
      Number(b.likes || 0) - Number(a.likes || 0) ||
      Number(a.submitted_at || 0) - Number(b.submitted_at || 0) ||
      String(a.level_id).localeCompare(String(b.level_id))
    )
    .slice(0, MAX_PENDING_ROWS);
}

function redact(value, secrets) {
  let result = String(value ?? "");
  for (const secret of secrets) {
    if (secret && secret.length >= 4) result = result.split(secret).join("[REDACTED]");
  }
  return result;
}

function secretsFromEnv() {
  return [
    process.env.SUPABASE_SECRET_KEY,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.IA_S3_ACCESS_KEY,
    process.env.IA_S3_SECRET_KEY
  ].filter(Boolean);
}

async function log(event, details = {}, level = "INFO") {
  const record = { at: new Date().toISOString(), level, event, ...details };
  const safeRecord = JSON.parse(redact(JSON.stringify(record), secretsFromEnv()));
  const line = JSON.stringify(safeRecord);
  console.log(line);
  if (activeLogPath) {
    try { await appendFile(activeLogPath, line + "\n", "utf8"); }
    catch (error) { console.error("Could not append home-worker log:", redact(error?.message || error, secretsFromEnv())); }
  }
}

async function loadEnvironment() {
  const envPath = join(WORKER_DIR, ".env");
  let source;
  try { source = await readFile(envPath, "utf8"); }
  catch {
    throw new Error("Missing home-worker/.env. Copy home-worker/.env.example to home-worker/.env and fill in the values locally.");
  }
  const parsed = parseEnvText(source);
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }

  const supabaseUrl = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  const iaAccessKey = process.env.IA_S3_ACCESS_KEY || "";
  const iaSecretKey = process.env.IA_S3_SECRET_KEY || "";
  const discoveryEnabled = parseBooleanFlag(process.env.GDLA_HOME_WORKER_DISCOVERY_ENABLED, false);
  const uploadEnabled = parseBooleanFlag(process.env.GDLA_HOME_WORKER_UPLOAD_ENABLED, false);
  if (!supabaseUrl || !supabaseKey) {
    throw new Error("Set SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) in home-worker/.env.");
  }
  if (!discoveryEnabled && !iaAccessKey) {
    throw new Error("Set IA_S3_ACCESS_KEY for Archive diagnostics, or enable GDLA_HOME_WORKER_DISCOVERY_ENABLED=true for metadata-only discovery.");
  }
  if (uploadEnabled && (!iaAccessKey || !iaSecretKey)) {
    throw new Error("Uploads are enabled, but IA_S3_ACCESS_KEY and IA_S3_SECRET_KEY are required.");
  }
  let parsedUrl;
  try { parsedUrl = new URL(supabaseUrl); } catch { throw new Error("SUPABASE_URL is not a valid URL."); }
  if (!["https:", "http:"].includes(parsedUrl.protocol)) throw new Error("SUPABASE_URL must use HTTP or HTTPS.");


  const pollSeconds = Number(process.env.GDLA_HOME_WORKER_POLL_SECONDS || 300);
  if (!Number.isInteger(pollSeconds) || pollSeconds < 60 || pollSeconds > 3600) {
    throw new Error("GDLA_HOME_WORKER_POLL_SECONDS must be an integer from 60 to 3600.");
  }
  const retentionDays = Number(process.env.GDLA_HOME_WORKER_LOG_RETENTION_DAYS || 30);
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
    throw new Error("GDLA_HOME_WORKER_LOG_RETENTION_DAYS must be an integer from 1 to 365.");
  }
  return {
    supabaseUrl, supabaseKey, iaAccessKey, iaSecretKey,
    discoveryEnabled, uploadEnabled, pollSeconds, retentionDays
  };
}

function acquireLocalLock() {
  const payload = JSON.stringify({ pid: process.pid, hostname: hostname(), startedAt: new Date().toISOString() });
  try {
    const fd = openSync(LOCK_PATH, "wx");
    writeFileSync(fd, payload, "utf8");
    closeSync(fd);
    localLockOwned = true;
    return;
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }

  let existing;
  try { existing = JSON.parse(readFileSync(LOCK_PATH, "utf8")); }
  catch {
    throw new Error("A home-worker lock file exists but cannot be read. Inspect and remove home-worker/data/home-worker.lock only after confirming no worker is running.");
  }
  const pid = Number(existing?.pid);
  if (Number.isSafeInteger(pid) && pid > 0) {
    try {
      process.kill(pid, 0);
      throw new Error("GDLA home worker is already running (PID " + pid + ").");
    } catch (error) {
      if (error?.message?.startsWith("GDLA home worker is already running")) throw error;
      if (error?.code !== "ESRCH") {
        throw new Error("Could not verify the existing home-worker process. Inspect home-worker/data/home-worker.lock before removing it.");
      }
    }
  }
  unlinkSync(LOCK_PATH);
  const fd = openSync(LOCK_PATH, "wx");
  writeFileSync(fd, payload, "utf8");
  closeSync(fd);
  localLockOwned = true;
}

function releaseLocalLock() {
  if (!localLockOwned) return;
  try {
    const existing = JSON.parse(readFileSync(LOCK_PATH, "utf8"));
    if (Number(existing?.pid) === process.pid) unlinkSync(LOCK_PATH);
  } catch {}
  localLockOwned = false;
}

async function prepareLocalFiles(retentionDays) {
  await mkdir(LOG_DIR, { recursive: true });
  await mkdir(DATA_DIR, { recursive: true });
  const date = new Date().toISOString().slice(0, 10);
  activeLogPath = join(LOG_DIR, "home-worker-" + date + ".jsonl");
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  for (const name of await readdir(LOG_DIR)) {
    const match = name.match(/^home-worker-(\d{4}-\d{2}-\d{2})\.jsonl$/);
    if (match && Date.parse(match[1] + "T00:00:00Z") < cutoff) {
      await rm(join(LOG_DIR, name), { force: true });
    }
  }
}

function supabaseHeaders(config) {
  const headers = { apikey: config.supabaseKey, accept: "application/json", "cache-control": "no-store" };
  if (!config.supabaseKey.startsWith("sb_secret_")) headers.authorization = "Bearer " + config.supabaseKey;
  return headers;
}

async function fetchPendingWithPlayableData(config) {
  const pending = [];
  const baseUrl = new URL("/rest/v1/levels", config.supabaseUrl);
  baseUrl.searchParams.set("select", "level_id,submitted_at,title,likes,last_checked_at");
  baseUrl.searchParams.set("status", "eq.pending");
  baseUrl.searchParams.set("level_data", "not.is.null");
  baseUrl.searchParams.set("order", "likes.desc.nullslast,submitted_at.asc");

  for (let offset = 0; offset < MAX_PENDING_ROWS; offset += PAGE_SIZE) {
    const pageUrl = new URL(baseUrl);
    pageUrl.searchParams.set("limit", String(PAGE_SIZE));
    pageUrl.searchParams.set("offset", String(offset));
    const response = await fetch(pageUrl, { headers: supabaseHeaders(config), signal: AbortSignal.timeout(45000) });
    const body = await response.text();
    if (!response.ok) throw new Error("Supabase queue read returned HTTP " + response.status + ": " + body.slice(0, 300));
    let rows;
    try { rows = body ? JSON.parse(body) : []; }
    catch { throw new Error("Supabase queue read returned invalid JSON."); }
    if (!Array.isArray(rows)) throw new Error("Supabase queue response was not an array.");
    pending.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  return pending;
}

async function checkArchiveLimit(config, firstLevelId) {
  const target = new URL("https://s3.us.archive.org/");
  target.searchParams.set("check_limit", "1");
  target.searchParams.set("accesskey", config.iaAccessKey);
  target.searchParams.set("bucket", "gd-level-archive-" + String(firstLevelId));

  let response;
  let responseText;
  try {
    response = await fetch(target, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20000) });
    responseText = await response.text();
  } catch (error) {
    return {
      httpStatus: null, httpOk: false, overLimit: null, rationingEngaged: null,
      verified: false, acceptsUploads: false, reason: "network_error",
      error: String(error?.message || error).slice(0, 200)
    };
  }

  let data = null;
  try { data = responseText ? JSON.parse(responseText) : null; } catch {}
  const hasOverLimit = !!data && typeof data === "object" && Object.hasOwn(data, "over_limit");
  const overLimitRaw = hasOverLimit ? data.over_limit : null;
  const overLimit = overLimitRaw === null ? null : Number(overLimitRaw);
  const rationingRaw = data && typeof data === "object" ? data.detail?.rationing_engaged : undefined;
  const rationingEngaged = rationingRaw === undefined ? null : Number(rationingRaw);
  const verified = response.ok && hasOverLimit && overLimit === 0;
  const reason = !response.ok ? "http_" + response.status
    : !data || typeof data !== "object" ? "invalid_json"
      : !hasOverLimit ? "missing_over_limit"
        : overLimit !== 0 ? "over_limit"
          : rationingEngaged !== null && rationingEngaged > 0 ? "rationing_engaged" : null;

  return {
    httpStatus: response.status, httpOk: response.ok, overLimit, rationingEngaged,
    verified, acceptsUploads: verified && !(rationingEngaged !== null && rationingEngaged > 0), reason
  };
}

async function writeHeartbeat(details) {
  const tempPath = HEARTBEAT_PATH + ".tmp";
  await writeFile(tempPath, JSON.stringify({
    pid: process.pid, hostname: hostname(), updatedAt: new Date().toISOString(), ...details
  }, null, 2), "utf8");
  await rename(tempPath, HEARTBEAT_PATH);
}

function streamChildOutput(stream, streamName, eventPrefix = "UPLOADER") {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (line.trim()) void log(eventPrefix + "_" + streamName, { line: redact(line, secretsFromEnv()) });
    }
  });
  stream.on("end", () => {
    if (buffer.trim()) void log(eventPrefix + "_" + streamName, { line: redact(buffer, secretsFromEnv()) });
  });
}

function startExistingUploader(currentHour) {
  if (uploadChild || lastLocalUploadHour === currentHour) return false;
  const uploaderPath = join(REPO_ROOT, "scripts", "hourly-uploader.mjs");
  const childEnv = { ...process.env };
  delete childEnv.FORCE_UPLOAD_SLOT;

  void log("LOCAL_UPLOADER_STARTING", {
    utcHourSlot: currentHour,
    uploader: "scripts/hourly-uploader.mjs",
    coordination: "Supabase hourly_runs unique hour_slot"
  });
  lastLocalUploadHour = currentHour;
  uploadChild = spawn(process.execPath, [uploaderPath], {
    cwd: REPO_ROOT, env: childEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true
  });
  streamChildOutput(uploadChild.stdout, "STDOUT");
  streamChildOutput(uploadChild.stderr, "STDERR");
  uploadChild.on("error", (error) => {
    void log("LOCAL_UPLOADER_PROCESS_ERROR", { error: error?.message || String(error) }, "ERROR");
    uploadChild = null;
  });
  uploadChild.on("close", (code, signal) => {
    void log("LOCAL_UPLOADER_EXITED", { exitCode: code, signal });
    uploadChild = null;
  });
  return true;
}

async function runLocalDiscoveryWorker(scriptName, label) {
  const allowedScripts = new Set([
    "level-submission-worker.mjs",
    "branch-scan-worker.mjs"
  ]);
  if (!allowedScripts.has(scriptName)) throw new Error("Unsupported local discovery worker script.");
  const scriptPath = join(REPO_ROOT, "scripts", scriptName);
  const childEnv = { ...process.env, WORKER_COUNT: "1" };
  await log("LOCAL_DISCOVERY_WORKER_STARTING", {
    label, script: "scripts/" + scriptName,
    coordination: "Supabase atomic gdla_claim_archive_job lease"
  });

  const result = await new Promise((resolveResult) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolveResult(value);
    };
    const child = spawn(process.execPath, [scriptPath], {
      cwd: REPO_ROOT, env: childEnv,
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true
    });
    const prefix = "DISCOVERY_" + label.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
    streamChildOutput(child.stdout, "STDOUT", prefix);
    streamChildOutput(child.stderr, "STDERR", prefix);
    child.on("error", (error) => finish({
      status: "error", exitCode: null,
      error: String(error?.message || error).slice(0, 400)
    }));
    child.on("close", (code, signal) => finish({
      status: code === 0 ? "completed" : "failed",
      exitCode: code,
      signal: signal || null
    }));
  });

  await log("LOCAL_DISCOVERY_WORKER_FINISHED", { label, script: scriptName, ...result },
    result.status === "completed" ? "INFO" : "WARN");
  return { label, script: scriptName, ...result };
}

async function runLocalDiscoveryWorkers() {
  const results = [];
  // Run sequentially. The Boomlings request pacer is process-local, so separate
  // worker processes must not overlap their outbound Geometry Dash requests.
  results.push(await runLocalDiscoveryWorker(
    "level-submission-worker.mjs", "id-profile-submission"
  ));
  results.push(await runLocalDiscoveryWorker(
    "branch-scan-worker.mjs", "branch-scan"
  ));
  return results;
}

async function runCycle(config) {
  const discoveryResults = config.discoveryEnabled
    ? await runLocalDiscoveryWorkers()
    : [];
  if (config.discoveryEnabled) {
    await log("LOCAL_DISCOVERY_CYCLE_FINISHED", {
      workers: discoveryResults,
      note: "The local workers use the same atomic Supabase job claims as GitHub Actions."
    });
  }

  // Metadata-only mode does not need Internet Archive credentials and never
  // starts the playable-data uploader.
  if (!config.iaAccessKey) {
    await log("ARCHIVE_DIAGNOSTICS_SKIPPED", {
      reason: "discovery-only mode; IA_S3_ACCESS_KEY is not configured",
      uploadEnabled: config.uploadEnabled
    });
    await writeHeartbeat({
      status: "discovery-only",
      discoveryEnabled: config.discoveryEnabled,
      discoveryWorkers: discoveryResults,
      archive: null,
      uploadEnabled: config.uploadEnabled,
      uploadRunning: !!uploadChild
    });
    return;
  }

  const now = Date.now();
  const rows = await fetchPendingWithPlayableData(config);
  const selected = selectEligiblePending(rows, now);
  const queueInfo = {
    pendingWithPlayableDataCount: rows.length,
    eligibleCount: selected.length,
    selectedCount: selected.length,
    levelIds: selected.map((row) => String(row.level_id))
  };
  await log("QUEUE_SNAPSHOT", queueInfo);

  if (!selected.length) {
    await log("QUEUE_IDLE", {
      pendingWithPlayableDataCount: rows.length,
      note: rows.length ? "All rows with playable data are inside the six-hour retry cooldown." : "No pending rows with playable data were found."
    });
    await writeHeartbeat({
      status: "idle", queue: queueInfo, archive: null,
      discoveryEnabled: config.discoveryEnabled, discoveryWorkers: discoveryResults,
      uploadEnabled: config.uploadEnabled, uploadRunning: !!uploadChild
    });
    return;
  }

  const archive = await checkArchiveLimit(config, selected[0].level_id);
  await log("INTERNET_ARCHIVE_LIMIT_CHECK", archive, archive.acceptsUploads ? "INFO" : "WARN");
  await writeHeartbeat({
    status: archive.acceptsUploads ? "archive-accepting" : "archive-blocked",
    queue: queueInfo, archive,
    discoveryEnabled: config.discoveryEnabled, discoveryWorkers: discoveryResults,
    uploadEnabled: config.uploadEnabled, uploadRunning: !!uploadChild
  });

  if (!archive.acceptsUploads) {
    if (config.uploadEnabled) await log("UPLOAD_WAITING_FOR_ARCHIVE", {
      reason: archive.reason || "archive_limit_not_verified", selectedCount: selected.length
    }, "WARN");
    return;
  }
  if (!config.uploadEnabled) {
    await log("UPLOAD_DISABLED_BY_CONFIGURATION", {
      selectedCount: selected.length,
      note: "Diagnostics are active; set GDLA_HOME_WORKER_UPLOAD_ENABLED=true only after reviewing the first read-only check."
    });
    return;
  }
  if (uploadChild) {
    await log("UPLOAD_ALREADY_RUNNING", { pid: uploadChild.pid });
    return;
  }
  const currentUtcHour = Math.floor(now / 3600000);
  startExistingUploader(currentUtcHour);
}

async function main() {
  const once = process.argv.includes("--once");
  const config = await loadEnvironment();
  await prepareLocalFiles(config.retentionDays);
  acquireLocalLock();

  const abortController = new AbortController();
  const stop = () => abortController.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    await log("HOME_WORKER_STARTED", {
      version: 2, repoRoot: REPO_ROOT, pollSeconds: config.pollSeconds,
      discoveryEnabled: config.discoveryEnabled,
      uploadEnabled: config.uploadEnabled, mode: once ? "once" : "continuous",
      note: config.discoveryEnabled
        ? "Metadata jobs are processed via Supabase atomic claims; Archive uploads remain controlled separately."
        : "Diagnostics do not modify Supabase rows."
    });
    do {
      try {
        await runCycle(config);
      } catch (error) {
        await log("CYCLE_ERROR", { error: redact(error?.stack || error?.message || error, secretsFromEnv()) }, "ERROR");
        await writeHeartbeat({
          status: "error", error: redact(error?.message || error, secretsFromEnv()),
          discoveryEnabled: config.discoveryEnabled,
          uploadEnabled: config.uploadEnabled, uploadRunning: !!uploadChild
        }).catch(() => {});
      }
      if (once || abortController.signal.aborted) break;
      try { await delay(config.pollSeconds * 1000, undefined, { signal: abortController.signal }); }
      catch { break; }
    } while (!abortController.signal.aborted);
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await log("HOME_WORKER_STOPPING", uploadChild ? { uploaderPid: uploadChild.pid, note: "The child uploader is allowed to finish." } : {});
    releaseLocalLock();
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error("GDLA home worker failed:", redact(error?.stack || error?.message || error, secretsFromEnv()));
    releaseLocalLock();
    process.exitCode = 1;
  });
}
