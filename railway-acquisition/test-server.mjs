import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const port = 31_000 + Math.floor(Math.random() * 5_000);
const triggerSecret = "gdla-test-trigger-secret";
const base = "http://127.0.0.1:" + port;
const child = spawn(process.execPath, ["server.mjs"], {
  env: {
    ...process.env,
    PORT: String(port),
    GDLA_ADMIN_TOKEN: "test-only-admin-token",
    GDLA_TRIGGER_SECRET: triggerSecret,
    RAILWAY_VOLUME_MOUNT_PATH: "/tmp/gdla-test-volume"
  },
  stdio: ["ignore", "pipe", "pipe"]
});
let output = "";
child.stdout.on("data", (chunk) => { output += chunk.toString(); });
child.stderr.on("data", (chunk) => { output += chunk.toString(); });

async function waitForHealth() {
  const deadline = Date.now() + 8_000;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("Server exited before health check: " + output);
    try {
      const response = await fetch(base + "/health", { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return await response.json();
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("Server did not become healthy: " + String(lastError || "") + "\n" + output);
}

try {
  const health = await waitForHealth();
  assert.equal(health.ok, true);
  assert.equal(health.adminTokenConfigured, true);
  assert.equal(health.triggerTokenConfigured, true);
  assert.equal(health.persistentVolumeAttached, true);
  assert.equal(health.catalogueDiscoveryVersion, 2);
  assert.equal(health.discoveryOnlySupported, true);
  assert.equal(health.boomlingsMinusOneDiagnosticsVersion, 1);
  assert.equal(health.boomlingsDownloadClientFieldsVersion, 1);
  assert.equal(health.targetedRetryVersion, 1);
  assert.equal(health.targetedRetryMaxIds, 50);
  assert.equal(health.targetedRetryMaxLevels, 50);
  assert.ok(health.catalogueDiscoverySurfaces.includes("lists"));
  assert.ok(health.catalogueDiscoverySurfaces.includes("gauntlets"));
  assert.ok(health.catalogueDiscoverySurfaces.includes("map-packs"));

  const statusWithoutToken = await fetch(base + "/status");
  assert.equal(statusWithoutToken.status, 401);

  const statusWithToken = await fetch(base + "/status", {
    headers: { "x-gdla-trigger-token": triggerSecret }
  });
  assert.equal(statusWithToken.status, 200);
  assert.equal((await statusWithToken.json()).lastRun, null);

  const unauthorizedRun = await fetch(base + "/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ maxLevels: 1, discover: false })
  });
  assert.equal(unauthorizedRun.status, 401);

  const rejectedOversizedRun = await fetch(base + "/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gdla-trigger-token": triggerSecret
    },
    body: JSON.stringify({ maxLevels: 11, discover: false })
  });
  assert.equal(rejectedOversizedRun.status, 400);

  const rejectedRetryIdsNotArray = await fetch(base + "/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gdla-trigger-token": triggerSecret
    },
    body: JSON.stringify({ maxLevels: 1, discover: false, retryIds: "153529137" })
  });
  assert.equal(rejectedRetryIdsNotArray.status, 400);

  const rejectedInvalidRetryId = await fetch(base + "/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gdla-trigger-token": triggerSecret
    },
    body: JSON.stringify({ maxLevels: 1, discover: false, retryIds: ["0"] })
  });
  assert.equal(rejectedInvalidRetryId.status, 400);

  const rejectedTooManyRetryIds = await fetch(base + "/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gdla-trigger-token": triggerSecret
    },
    body: JSON.stringify({
      maxLevels: 1, discover: false,
      retryIds: Array.from({ length: 51 }, (_, index) => String(index + 1))
    })
  });
  assert.equal(rejectedTooManyRetryIds.status, 400);

  const rejectedTargetedBatchTooLarge = await fetch(base + "/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gdla-trigger-token": triggerSecret
    },
    body: JSON.stringify({
      maxLevels: 51, discover: false,
      retryIds: Array.from({ length: 50 }, (_, index) => String(index + 1))
    })
  });
  assert.equal(rejectedTargetedBatchTooLarge.status, 400);

  const rejectedTargetedDiscoveryOnly = await fetch(base + "/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gdla-trigger-token": triggerSecret
    },
    body: JSON.stringify({ maxLevels: 1, discoveryOnly: true, retryIds: ["153529137"] })
  });
  assert.equal(rejectedTargetedDiscoveryOnly.status, 400);

  const rejectedInvalidDiscoveryOnly = await fetch(base + "/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gdla-trigger-token": triggerSecret
    },
    body: JSON.stringify({ maxLevels: 1, discover: true, discoveryOnly: "yes" })
  });
  assert.equal(rejectedInvalidDiscoveryOnly.status, 400);

  const rejectedConflictingDiscoveryOnly = await fetch(base + "/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gdla-trigger-token": triggerSecret
    },
    body: JSON.stringify({ maxLevels: 1, discover: false, discoveryOnly: true })
  });
  assert.equal(rejectedConflictingDiscoveryOnly.status, 400);

  console.log("SERVER SELF-TEST PASSED: health, auth, status, bounded-run, targeted retry validation and discovery-only validation; no acquisition was started.");
} finally {
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 2_500))
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
}
