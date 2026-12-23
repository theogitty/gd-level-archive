// Read-only control probe for the official getGJLevels21.php type-10 ID lookup.
// Gets a fresh public level ID from the type-4 Recent catalogue, verifies that ID with
// type=10, and only then checks the supplied target IDs.
// Sends no player credentials, does not contact the archive API, and makes no database writes.
const ENDPOINT = "https://www.boomlings.com/database/getGJLevels21.php";
const COMMON_SECRET = "Wmfd2893gb7";
const REQUEST_DELAY_MS = 3_000;

function buildBody(str, type) {
  return new URLSearchParams({
    secret: COMMON_SECRET,
    gameVersion: "22",
    binaryVersion: "51",
    gdw: "0",
    type: String(type),
    diff: "-",
    len: "-",
    page: "0",
    total: "0",
    str
  });
}

function parsePageInfo(section) {
  const values = String(section || "").split(":");
  if (values.length < 3 || values.slice(0, 3).some((part) => !/^\d+$/.test(part))) {
    return null;
  }
  return { total: Number(values[0]), offset: Number(values[1]), amount: Number(values[2]) };
}

function extractLevelIds(section) {
  const ids = [];
  for (const record of String(section || "").split("|")) {
    const match = /^1:(\d+):/.exec(record);
    if (match) ids.push(match[1]);
  }
  return ids;
}

function classifyHttpFailure(responseText, httpStatus) {
  const text = String(responseText ?? "");
  if (httpStatus === 403 && /error code:\s*1005|error\s*1005/i.test(text)) {
    return { diagnosis: "cloudflare-asn-block-1005", marker: "http-403" };
  }
  if (httpStatus === 403) return { diagnosis: "http-403-not-classified", marker: "http-403" };
  if (httpStatus === 429 || /error code:\s*1015|error\s*1015/i.test(text)) {
    return { diagnosis: "rate-limited", marker: "http-429-or-1015" };
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { diagnosis: "http-error", marker: "http-" + httpStatus };
  }
  return null;
}

function parseRecentCatalogueResponse(responseText, httpStatus) {
  const text = String(responseText ?? "");
  const httpFailure = classifyHttpFailure(text, httpStatus);
  if (httpFailure) return httpFailure;
  if (text.trim() === "-1") {
    return { diagnosis: "recent-catalogue-returned-minus-one", marker: "-1" };
  }
  if (!text.trim()) return { diagnosis: "recent-catalogue-empty-response", marker: "empty" };

  const sections = text.split("#");
  if (sections.length < 4 || !parsePageInfo(sections[3])) {
    return {
      diagnosis: "recent-catalogue-unexpected-response",
      marker: "malformed",
      responsePrefix: text.slice(0, 100)
    };
  }
  const ids = extractLevelIds(sections[0]);
  if (!ids.length) {
    return { diagnosis: "recent-catalogue-had-no-level-ids", marker: "valid-empty-list" };
  }
  return {
    diagnosis: "recent-control-id-found",
    marker: "valid-recent-catalogue",
    controlLevelId: ids[0],
    returnedCount: ids.length
  };
}

function parseLookupResponse(responseText, httpStatus, requestedId) {
  const text = String(responseText ?? "");
  const httpFailure = classifyHttpFailure(text, httpStatus);
  if (httpFailure) return httpFailure;
  if (text.trim() === "-1") {
    return { diagnosis: "game-server-returned-minus-one", marker: "-1" };
  }
  if (!text.trim()) return { diagnosis: "empty-response", marker: "empty" };

  const sections = text.split("#");
  if (sections.length < 4 || !parsePageInfo(sections[3])) {
    return {
      diagnosis: "unexpected-response",
      marker: "malformed",
      responsePrefix: text.slice(0, 100)
    };
  }

  const returnedIds = extractLevelIds(sections[0]);
  const found = returnedIds.includes(requestedId);
  return {
    diagnosis: found ? "requested-id-found" : returnedIds.length ? "valid-list-without-requested-id" : "valid-empty-list",
    marker: "valid-level-list",
    returnedCount: returnedIds.length,
    requestedIdFound: found,
    returnedIds: returnedIds.slice(0, 10)
  };
}

function selfTest() {
  const recentBody = buildBody("", 4);
  const lookupBody = buildBody("128", 10);
  if (recentBody.get("type") !== "4" || recentBody.get("str") !== "" ||
      lookupBody.get("type") !== "10" || lookupBody.get("str") !== "128" ||
      lookupBody.get("secret") !== COMMON_SECRET ||
      lookupBody.get("gameVersion") !== "22" || lookupBody.get("binaryVersion") !== "51") {
    throw new Error("Self-test failed: Recent/type-10 request bodies.");
  }

  const fixture = "1:128:2:Example:3::4:abc|1:129:2:Example 2:3::4:def#129:User:123##2:0:10#hash";
  const recent = parseRecentCatalogueResponse(fixture, 200);
  const found = parseLookupResponse(fixture, 200, "128");
  const missing = parseLookupResponse(fixture, 200, "777");
  const rejected = parseLookupResponse("-1", 200, "128");
  const recentRejected = parseRecentCatalogueResponse("-1", 200);
  if (recent.diagnosis !== "recent-control-id-found" || recent.controlLevelId !== "128" ||
      found.diagnosis !== "requested-id-found" ||
      missing.diagnosis !== "valid-list-without-requested-id" ||
      rejected.diagnosis !== "game-server-returned-minus-one" ||
      recentRejected.diagnosis !== "recent-catalogue-returned-minus-one") {
    throw new Error("Self-test failed: Recent/type-10 response classifications.");
  }
  console.log("SELF-TEST PASSED: Recent catalogue control, type-10 requests, and response classifications.");
}

function parseIds(argv) {
  if (argv.includes("--self-test")) return [];
  const values = argv.filter((value) => value !== "--control");
  const ids = [...new Set(values.map((value) => value.trim()))];
  if (!ids.length) {
    throw new Error("Supply one or more numeric target IDs. Example: node scripts/probe-boomlings-id-lookup.mjs 153529137");
  }
  if (ids.length > 19 || ids.some((id) => !/^\d{1,12}$/.test(id) || id === "0")) {
    throw new Error("Supply 1 to 19 positive numeric target IDs.");
  }
  return ids;
}

async function post(body) {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "User-Agent": "",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body,
    redirect: "follow",
    signal: AbortSignal.timeout(25_000)
  });
  const text = await response.text();
  return { response, text };
}

async function probeRecentCatalogue() {
  const { response, text } = await post(buildBody("", 4));
  return {
    httpStatus: response.status,
    ...parseRecentCatalogueResponse(text, response.status),
    responseBytes: Buffer.byteLength(text)
  };
}

async function probeType10(id, role) {
  const { response, text } = await post(buildBody(id, 10));
  return {
    role,
    requestedLevelId: id,
    httpStatus: response.status,
    ...parseLookupResponse(text, response.status, id),
    responseBytes: Buffer.byteLength(text)
  };
}

function isHardStop(diagnosis) {
  return diagnosis === "cloudflare-asn-block-1005" ||
    diagnosis === "http-403-not-classified" ||
    diagnosis === "rate-limited" ||
    diagnosis === "http-error" ||
    diagnosis === "unexpected-response";
}

function networkErrorResult(step, error, id) {
  return {
    step,
    ...(id ? { requestedLevelId: id } : {}),
    diagnosis: "network-or-runtime-error",
    error: String(error).slice(0, 220),
    cause: String(error?.cause?.code || error?.cause?.message || "").slice(0, 120)
  };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--self-test")) return selfTest();
  const targetIds = parseIds(argv);

  console.log("Read-only Boomlings Recent/type-10 control probe.");
  console.log("It checks the public Recent catalogue, verifies a freshly listed ID through type=10, then checks your target IDs.");
  console.log("No player credentials, archive credentials, database writes, cooldown changes, or download-count increments are used.");

  let recent;
  try {
    recent = await probeRecentCatalogue();
    console.log("RESULT " + JSON.stringify({ step: "recent-catalogue-control", ...recent }));
  } catch (error) {
    console.log("RESULT " + JSON.stringify(networkErrorResult("recent-catalogue-control", error)));
    console.log("RESULT " + JSON.stringify({
      step: "target-checks",
      diagnosis: "skipped-because-no-live-type-10-control-could-be-established"
    }));
    return;
  }

  if (recent.diagnosis !== "recent-control-id-found") {
    console.log("RESULT " + JSON.stringify({
      step: "type-10-control",
      diagnosis: "skipped-because-recent-catalogue-did-not-provide-a-valid-control"
    }));
    console.log("RESULT " + JSON.stringify({
      step: "target-checks",
      diagnosis: "skipped-because-no-live-type-10-control-could-be-established"
    }));
    return;
  }

  const controlId = recent.controlLevelId;
  await new Promise((resolve) => setTimeout(resolve, REQUEST_DELAY_MS));

  let control;
  try {
    control = await probeType10(controlId, "control");
    console.log("RESULT " + JSON.stringify({ step: "type-10-control", ...control }));
  } catch (error) {
    console.log("RESULT " + JSON.stringify(networkErrorResult("type-10-control", error, controlId)));
    console.log("RESULT " + JSON.stringify({
      step: "target-checks",
      diagnosis: "skipped-because-live-type-10-control-failed"
    }));
    return;
  }

  if (control.diagnosis !== "requested-id-found") {
    console.log("RESULT " + JSON.stringify({
      step: "target-checks",
      diagnosis: "skipped-because-live-type-10-control-failed",
      controlDiagnosis: control.diagnosis
    }));
    return;
  }

  const targets = targetIds.filter((id) => id !== controlId);
  if (!targets.length) {
    console.log("RESULT " + JSON.stringify({
      step: "target-checks",
      diagnosis: "no-distinct-target-ids-supplied"
    }));
    return;
  }

  for (let index = 0; index < targets.length; index += 1) {
    const id = targets[index];
    await new Promise((resolve) => setTimeout(resolve, REQUEST_DELAY_MS));
    try {
      const result = await probeType10(id, "target");
      console.log("RESULT " + JSON.stringify({ step: "target-lookup", ...result }));
      if (isHardStop(result.diagnosis)) {
        console.log("RESULT " + JSON.stringify({
          step: "remaining-target-checks",
          diagnosis: "stopped-after-endpoint-or-response-error",
          remaining: targets.length - index - 1
        }));
        return;
      }
    } catch (error) {
      console.log("RESULT " + JSON.stringify(networkErrorResult("target-lookup", error, id)));
      console.log("RESULT " + JSON.stringify({
        step: "remaining-target-checks",
        diagnosis: "stopped-after-network-or-runtime-error",
        remaining: targets.length - index - 1
      }));
      return;
    }
  }
}

await main();
