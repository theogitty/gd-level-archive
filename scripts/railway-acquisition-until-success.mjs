import assert from "node:assert/strict";

export function normalizeWorkerUrl(value) {
  let base = String(value || "").trim();
  while (base.endsWith("/")) base = base.slice(0, -1);
  return base;
}

export function interpretWorkerRun(lastRun, expectedJobId) {
  if (!lastRun || String(lastRun.id || "") !== expectedJobId) {
    return { state: "waiting" };
  }
  if (lastRun.status === "failed") {
    return { state: "failed", error: String(lastRun.error || "Unknown worker error") };
  }
  if (lastRun.status !== "completed") {
    return { state: "running" };
  }

  const acquisition = lastRun.result?.acquisition || {};
  const acquired = Number(acquisition.acquired || 0);
  return {
    state: acquired > 0 ? "success" : "retry",
    acquired,
    requests: Number(acquisition.requests || 0),
    unavailable: Number(acquisition.unavailable || 0),
    errors: Number(acquisition.errors || 0),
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
  const githubToken = String(process.env.GITHUB_TOKEN || "");
  const repository = String(process.env.GITHUB_REPOSITORY || "");
  const workflowFile = "railway-acquisition-until-success.yml";

  if (!base.startsWith("https://")) {
    throw new Error("RAILWAY_WORKER_URL must be an https:// Railway domain.");
  }
  if (!triggerSecret) throw new Error("RAILWAY_TRIGGER_SECRET is empty.");
  if (!githubToken || !repository) {
    throw new Error("GitHub workflow-disable credentials are unavailable.");
  }
  if (![1, 5, 10].includes(maxLevels)) {
    throw new Error("MAX_LEVELS must be 1, 5, or 10.");
  }

  const workflowInfoResponse = await fetch(
    "https://api.github.com/repos/" + repository + "/actions/workflows/" + workflowFile,
    {
      headers: {
        accept: "application/vnd.github+json",
        authorization: "Bearer " + githubToken,
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(20_000),
    }
  );
  const workflowInfo = await readJson(workflowInfoResponse, "GitHub workflow state check");
  if (workflowInfo.state !== "active") {
    console.log("Retry workflow is not active (" + String(workflowInfo.state) + "); skipping this queued run.");
    return;
  }

  const triggerResponse = await fetch(base + "/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gdla-trigger-token": triggerSecret,
    },
    body: JSON.stringify({ maxLevels, discover: false }),
    signal: AbortSignal.timeout(30_000),
  });
  if (triggerResponse.status !== 202) {
    await readJson(triggerResponse, "Railway acquisition trigger");
    throw new Error("Railway trigger did not return HTTP 202.");
  }
  const trigger = await readJson(triggerResponse, "Railway acquisition trigger");
  const jobId = String(trigger.jobId || "");
  if (!jobId) {
    throw new Error("Railway accepted the request without returning a job ID.");
  }
  console.log("RAILWAY_BATCH_ACCEPTED " + JSON.stringify({
    jobId,
    maxLevels,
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

    if (outcome.state === "success" || outcome.state === "retry") {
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
      " to finish. The next scheduled cycle can inspect the worker again."
    );
  }

  console.log("GDLA_ACQUISITION_CYCLE_RESULT " + JSON.stringify({
    jobId,
    requests: completedOutcome.requests,
    acquired: completedOutcome.acquired,
    unavailable: completedOutcome.unavailable,
    errors: completedOutcome.errors,
    queueEmpty: completedOutcome.queueEmpty,
    stopReason: completedOutcome.stopReason,
  }));

  if (completedOutcome.state === "success") {
    const disableUrl =
      "https://api.github.com/repos/" + repository +
      "/actions/workflows/" + workflowFile + "/disable";
    const disableResponse = await fetch(disableUrl, {
      method: "PUT",
      headers: {
        accept: "application/vnd.github+json",
        authorization: "Bearer " + githubToken,
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (disableResponse.status !== 204) {
      const detail = (await disableResponse.text()).slice(0, 500);
      throw new Error(
        "A level was imported, but GitHub could not disable the retry workflow (HTTP " +
        disableResponse.status + "): " + detail
      );
    }
    console.log(
      "GDLA_FIRST_IMPORT_CONFIRMED " + completedOutcome.acquired +
      " level(s) imported. This workflow has disabled itself; no further scheduled acquisition batches will run."
    );
  } else {
    console.log(
      "No playable level was imported in this cycle. The workflow remains enabled and will retry at the next 15-minute schedule. " +
      "Unavailable levels remain subject to the worker's six-hour cooldown."
    );
  }
}

function selfTest() {
  assert.equal(
    normalizeWorkerUrl("https://example.up.railway.app///"),
    "https://example.up.railway.app"
  );
  assert.equal(
    interpretWorkerRun({ id: "other", status: "completed" }, "expected").state,
    "waiting"
  );
  assert.equal(
    interpretWorkerRun({
      id: "expected",
      status: "completed",
      result: { acquisition: { acquired: 1, requests: 1 } },
    }, "expected").state,
    "success"
  );
  assert.equal(
    interpretWorkerRun({
      id: "expected",
      status: "completed",
      result: { acquisition: { acquired: 0, unavailable: 5 } },
    }, "expected").state,
    "retry"
  );
  assert.equal(
    interpretWorkerRun({ id: "expected", status: "failed", error: "test" }, "expected").state,
    "failed"
  );
  console.log("SELF-TEST PASSED: URL normalization, worker job matching, first-import stop condition, retry condition and worker failure handling.");
}

if (process.argv[1]?.endsWith("railway-acquisition-until-success.mjs")) {
  if (process.argv.includes("--self-test")) {
    selfTest();
  } else {
    main().catch((error) => {
      console.error("GDLA_ACQUISITION_UNTIL_SUCCESS_FAILED " + String(error?.stack || error).slice(0, 1600));
      process.exitCode = 1;
    });
  }
}
