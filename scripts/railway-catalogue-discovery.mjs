import assert from "node:assert/strict";

export function normalizeWorkerUrl(value) {
  let base = String(value || "").trim();
  while (base.endsWith("/")) base = base.slice(0, -1);
  return base;
}

export function interpretDiscoveryRun(lastRun, expectedJobId) {
  if (!lastRun || String(lastRun.id || "") !== expectedJobId) return { state: "waiting" };
  if (lastRun.status === "failed") {
    return { state: "failed", error: String(lastRun.error || "Unknown Railway worker error") };
  }
  if (lastRun.status !== "completed") return { state: "running" };

  const discovery = lastRun.result?.discovery || {};
  if (discovery.disabled === true || discovery.ok === false) {
    return { state: "failed", error: String(discovery.reason || "Catalogue discovery was stopped by an upstream response") };
  }
  if (discovery.skipped === true) {
    return { state: "skipped", reason: String(discovery.reason || "Discovery interval has not elapsed") };
  }
  return {
    state: "success",
    pageRequests: Number(discovery.pageRequests || 0),
    discovered: Number(discovery.discovered || 0),
    inserted: Number(discovery.inserted || 0),
    duplicates: Number(discovery.duplicates || 0),
    deferred: Number(discovery.deferred || 0),
    capacityDeferred: Boolean(discovery.capacityDeferred),
    listPagesTracked: Number(discovery.listPagesTracked || 0),
  };
}

async function readJson(response, context) {
  const raw = await response.text();
  let payload;
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { response: raw.slice(0, 500) };
  }
  if (!response.ok) {
    throw new Error(context + " failed with HTTP " + response.status + ": " + JSON.stringify(payload));
  }
  return payload;
}

async function main() {
  const base = normalizeWorkerUrl(process.env.WORKER_URL);
  const triggerSecret = String(process.env.TRIGGER_SECRET || "");
  if (!base.startsWith("https://")) {
    throw new Error("RAILWAY_WORKER_URL must be an https:// Railway domain.");
  }
  if (!triggerSecret) throw new Error("RAILWAY_TRIGGER_SECRET is empty.");

  const triggerResponse = await fetch(base + "/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gdla-trigger-token": triggerSecret,
    },
    body: JSON.stringify({ maxLevels: 1, discover: true, discoveryOnly: true }),
    signal: AbortSignal.timeout(30_000),
  });
  const trigger = await readJson(triggerResponse, "Railway catalogue discovery trigger");
  if (triggerResponse.status !== 202) {
    throw new Error("Railway discovery trigger did not return HTTP 202.");
  }
  if (trigger.accepted === false) {
    console.log("GDLA_CATALOGUE_DISCOVERY_SKIPPED " + JSON.stringify({
      reason: "The Railway worker is already processing another bounded batch.",
      jobId: trigger.jobId || null,
    }));
    return;
  }

  const jobId = String(trigger.jobId || "");
  if (!jobId) throw new Error("Railway accepted discovery without returning a job ID.");
  console.log("GDLA_CATALOGUE_DISCOVERY_ACCEPTED " + JSON.stringify({ jobId }));

  const deadline = Date.now() + 40 * 60 * 1000;
  let outcome = { state: "waiting" };
  while (Date.now() < deadline) {
    const statusResponse = await fetch(base + "/status", {
      headers: { "x-gdla-trigger-token": triggerSecret },
      signal: AbortSignal.timeout(20_000),
    });
    const status = await readJson(statusResponse, "Railway discovery status");
    outcome = interpretDiscoveryRun(status.lastRun, jobId);
    if (outcome.state === "success" || outcome.state === "skipped") break;
    if (outcome.state === "failed") {
      throw new Error("Railway catalogue discovery failed: " + outcome.error);
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }

  if (outcome.state === "waiting" || outcome.state === "running") {
    throw new Error("Timed out waiting for Railway catalogue discovery job " + jobId + ".");
  }
  console.log("GDLA_CATALOGUE_DISCOVERY_RESULT " + JSON.stringify({ jobId, ...outcome }));
}

function selfTest() {
  assert.equal(
    normalizeWorkerUrl("https://example.up.railway.app///"),
    "https://example.up.railway.app"
  );
  assert.equal(interpretDiscoveryRun({ id: "other", status: "completed" }, "expected").state, "waiting");
  assert.equal(interpretDiscoveryRun({ id: "expected", status: "running" }, "expected").state, "running");
  assert.equal(interpretDiscoveryRun({
    id: "expected",
    status: "completed",
    result: { discovery: { ok: true, pageRequests: 53, discovered: 100, inserted: 40 } },
  }, "expected").state, "success");
  assert.equal(interpretDiscoveryRun({
    id: "expected",
    status: "completed",
    result: { discovery: { ok: true, skipped: true, reason: "recent run" } },
  }, "expected").state, "skipped");
  assert.equal(interpretDiscoveryRun({
    id: "expected",
    status: "completed",
    result: { discovery: { ok: false, disabled: true, reason: "HTTP 403" } },
  }, "expected").state, "failed");
  assert.equal(interpretDiscoveryRun({
    id: "expected", status: "failed", error: "test"
  }, "expected").state, "failed");
  console.log("SELF-TEST PASSED: worker URL normalization, expected-job matching, success, skip and upstream-stop states.");
}

if (process.argv[1]?.endsWith("railway-catalogue-discovery.mjs")) {
  if (process.argv.includes("--self-test")) {
    selfTest();
  } else {
    main().catch((error) => {
      console.error("GDLA_CATALOGUE_DISCOVERY_FAILED " + String(error?.stack || error).slice(0, 1600));
      process.exitCode = 1;
    });
  }
}
