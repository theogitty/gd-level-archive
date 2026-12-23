import assert from "node:assert/strict";

export function normalizeWorkerUrl(value) {
  let base = String(value || "").trim();
  while (base.endsWith("/")) base = base.slice(0, -1);
  return base;
}

export function parseRetryIds(value) {
  const raw = String(value || "").trim();
  if (!raw) return [];
  const parts = raw.split(",").map((item) => item.trim());
  if (parts.length > 50 || parts.some((id) => !/^\d{1,12}$/.test(id) || id === "0")) {
    throw new Error("RETRY_IDS must be a comma-separated list of at most 50 positive numeric level IDs.");
  }
  return [...new Set(parts)];
}

export function interpretWorkerRun(lastRun, expectedJobId) {
  if (!lastRun || String(lastRun.id || "") !== expectedJobId) return { state: "waiting" };
  if (lastRun.status === "failed") {
    return { state: "failed", error: String(lastRun.error || "Unknown worker error") };
  }
  if (lastRun.status !== "completed") return { state: "running" };

  const acquisition = lastRun.result?.acquisition || {};
  return {
    state: "completed",
    acquired: Number(acquisition.acquired || 0),
    requests: Number(acquisition.requests || 0),
    unavailable: Number(acquisition.unavailable || 0),
    errors: Number(acquisition.errors || 0),
    targetedRetryIdsCount: Number(acquisition.targetedRetryIdsCount || lastRun.result?.targetedRetryIdsCount || 0),
    targetedStatuses: Array.isArray(acquisition.targetedStatuses) ? acquisition.targetedStatuses : [],
    queueEmpty: Boolean(lastRun.result?.queueEmpty),
    stopReason: acquisition.stopReason || null,
  };
}

async function readJson(response, context) {
  const raw = await response.text();
  let value;
  try {
    value = raw ? JSON.parse(raw) : {};
  } catch {
    value = { response: raw.slice(0, 500) };
  }
  if (!response.ok) {
    throw new Error(context + " failed with HTTP " + response.status + ": " + JSON.stringify(value));
  }
  return value;
}

async function main() {
  const base = normalizeWorkerUrl(process.env.WORKER_URL);
  const triggerSecret = String(process.env.TRIGGER_SECRET || "");
  const maxLevels = Number(process.env.MAX_LEVELS || "5");
  const retryIds = parseRetryIds(process.env.RETRY_IDS || "");

  if (!base.startsWith("https://")) {
    throw new Error("RAILWAY_WORKER_URL must be an https:// Railway domain.");
  }
  if (!triggerSecret) throw new Error("RAILWAY_TRIGGER_SECRET is empty.");
  const maxAllowed = retryIds.length ? 50 : 10;
  if (!Number.isSafeInteger(maxLevels) || maxLevels < 1 || maxLevels > maxAllowed) {
    throw new Error(retryIds.length
      ? "MAX_LEVELS must be an integer from 1 to 50 for targeted retries."
      : "MAX_LEVELS must be an integer from 1 to 10 for ordinary queue acquisition.");
  }

  const payload = { maxLevels, discover: false };
  if (retryIds.length) payload.retryIds = retryIds;
  console.log("RAILWAY_BATCH_REQUEST " + JSON.stringify({
    maxLevels,
    targetedRetryIdsCount: retryIds.length,
    cooldownBypass: retryIds.length ? "only supplied IDs" : "none",
  }));

  const triggerResponse = await fetch(base + "/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gdla-trigger-token": triggerSecret,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });
  if (triggerResponse.status !== 202) {
    await readJson(triggerResponse, "Railway acquisition trigger");
    throw new Error("Railway trigger did not return HTTP 202.");
  }
  const trigger = await readJson(triggerResponse, "Railway acquisition trigger");
  const jobId = String(trigger.jobId || "");
  if (!jobId) throw new Error("Railway accepted the request without returning a job ID.");
  console.log("RAILWAY_BATCH_ACCEPTED " + JSON.stringify({
    jobId,
    maxLevels,
    targetedRetryIdsCount: retryIds.length,
    accepted: trigger.accepted,
  }));

  const deadline = Date.now() + 40 * 60 * 1000;
  let completedOutcome = null;
  while (Date.now() < deadline) {
    const statusResponse = await fetch(base + "/status", {
      headers: { "x-gdla-trigger-token": triggerSecret },
      signal: AbortSignal.timeout(20_000),
    });
    const status = await readJson(statusResponse, "Railway status check");
    const outcome = interpretWorkerRun(status.lastRun, jobId);

    if (outcome.state === "completed") {
      completedOutcome = outcome;
      break;
    }
    if (outcome.state === "failed") {
      throw new Error("Railway acquisition batch failed: " + outcome.error);
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }

  if (!completedOutcome) {
    throw new Error(
      "Timed out waiting for Railway batch " + jobId +
      " to finish. Check Railway logs and authenticated GET /status before starting another batch."
    );
  }

  console.log("GDLA_ACQUISITION_CYCLE_RESULT " + JSON.stringify({
    jobId,
    maxLevels,
    targetedRetryIdsCount: retryIds.length,
    requests: completedOutcome.requests,
    acquired: completedOutcome.acquired,
    unavailable: completedOutcome.unavailable,
    errors: completedOutcome.errors,
    queueEmpty: completedOutcome.queueEmpty,
    stopReason: completedOutcome.stopReason,
    targetedStatuses: completedOutcome.targetedStatuses,
  }));
  if (completedOutcome.acquired > 0) {
    console.log(
      "GDLA_PLAYABLE_IMPORT_CONFIRMED " + completedOutcome.acquired +
      " level(s) imported into Supabase. The existing hourly Internet Archive uploader remains responsible for verification and archiving."
    );
  } else {
    console.log(
      "No playable level was imported in this cycle. The scheduled workflow remains enabled; " +
      "the next scheduled cycle can retry eligible pending rows. Explicitly targeted IDs alone bypass the six-hour acquisition cooldown."
    );
  }
}

function selfTest() {
  assert.equal(normalizeWorkerUrl("https://example.up.railway.app///"), "https://example.up.railway.app");
  assert.deepEqual(parseRetryIds("153529137, 153578988,153529137"), ["153529137", "153578988"]);
  assert.deepEqual(parseRetryIds(""), []);
  assert.throws(() => parseRetryIds("1,abc"));
  assert.throws(() => parseRetryIds("0"));
  assert.throws(() => parseRetryIds(Array.from({ length: 51 }, (_, index) => index + 1).join(",")));
  assert.equal(
    interpretWorkerRun({ id: "other", status: "completed" }, "expected").state,
    "waiting"
  );
  assert.equal(
    interpretWorkerRun({
      id: "expected",
      status: "completed",
      result: { acquisition: {
        acquired: 3, requests: 3, targetedRetryIdsCount: 4,
        targetedStatuses: [{ levelId: "153529137", category: "eligible", status: "pending" }]
      } },
    }, "expected").acquired,
    3
  );
  assert.equal(
    interpretWorkerRun({
      id: "expected",
      status: "completed",
      result: { acquisition: { acquired: 0, unavailable: 5 } },
    }, "expected").state,
    "completed"
  );
  assert.equal(
    interpretWorkerRun({ id: "expected", status: "failed", error: "test" }, "expected").state,
    "failed"
  );
  console.log("SELF-TEST PASSED: URL normalization, targeted ID parsing, worker job matching, continuous-run completion and failure handling.");
}

if (process.argv[1]?.endsWith("railway-acquisition-run.mjs")) {
  if (process.argv.includes("--self-test")) {
    selfTest();
  } else {
    main().catch((error) => {
      console.error("GDLA_ACQUISITION_RUN_FAILED " + String(error?.stack || error).slice(0, 1600));
      process.exitCode = 1;
    });
  }
}
