// Read-only diagnostic for the official getGJLevels21.php ID-list lookup.
// Gets several IDs from the public Recent catalogue, tests type=10 with a comma-separated
// batch, then tests documented type=19 only if type=10 is inconclusive.
// Target IDs are tested only after one lookup type successfully returns every live control ID.
const ENDPOINT = "https://www.boomlings.com/database/getGJLevels21.php";
const COMMON_SECRET = "Wmfd2893gb7";
const REQUEST_DELAY_MS = 3_000;
const CONTROL_ID_COUNT = 3;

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
  return [...new Set(ids)];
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
  if (ids.length < CONTROL_ID_COUNT) {
    return {
      diagnosis: "recent-catalogue-too-few-level-ids",
      marker: "valid-recent-catalogue",
      returnedIds: ids
    };
  }
  return {
    diagnosis: "recent-control-ids-found",
    marker: "valid-recent-catalogue",
    controlLevelIds: ids.slice(0, CONTROL_ID_COUNT),
    returnedCount: ids.length
  };
}

function parseIdListResponse(responseText, httpStatus, requestedIds) {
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
  const foundIds = requestedIds.filter((id) => returnedIds.includes(id));
  const missingIds = requestedIds.filter((id) => !returnedIds.includes(id));
  return {
    diagnosis: foundIds.length === requestedIds.length
      ? "all-requested-ids-found"
      : foundIds.length
        ? "partial-requested-ids-found"
        : returnedIds.length
          ? "valid-list-without-requested-ids"
          : "valid-empty-list",
    marker: "valid-level-list",
    requestedCount: requestedIds.length,
    foundCount: foundIds.length,
    foundIds,
    missingIds,
    returnedCount: returnedIds.length,
    returnedIds: returnedIds.slice(0, 15)
  };
}

function selfTest() {
  const recentBody = buildBody("", 4);
  const type10Body = buildBody("128,129,130", 10);
  const type19Body = buildBody("128,129,130", 19);
  if (recentBody.get("type") !== "4" || recentBody.get("str") !== "" ||
      type10Body.get("type") !== "10" || type10Body.get("str") !== "128,129,130" ||
      type19Body.get("type") !== "19" || type19Body.get("str") !== "128,129,130" ||
      type10Body.get("secret") !== COMMON_SECRET ||
      type10Body.get("gameVersion") !== "22" || type10Body.get("binaryVersion") !== "51") {
    throw new Error("Self-test failed: Recent/type-10/type-19 request bodies.");
  }

  const fixture = "1:128:2:Example:3::4:abc|1:129:2:Example 2:3::4:def|1:130:2:Example 3:3::4:ghi#129:User:123##3:0:3#hash";
  const recent = parseRecentCatalogueResponse(fixture, 200);
  const allFound = parseIdListResponse(fixture, 200, ["128", "129", "130"]);
  const partial = parseIdListResponse(fixture, 200, ["128", "777"]);
  const missing = parseIdListResponse(fixture, 200, ["777", "778"]);
  const rejected = parseIdListResponse("-1", 200, ["128", "129"]);
  if (recent.diagnosis !== "recent-control-ids-found" ||
      recent.controlLevelIds.join(",") !== "128,129,130" ||
      allFound.diagnosis !== "all-requested-ids-found" ||
      partial.diagnosis !== "partial-requested-ids-found" ||
      missing.diagnosis !== "valid-list-without-requested-ids" ||
      rejected.diagnosis !== "game-server-returned-minus-one") {
    throw new Error("Self-test failed: Recent/type-10/type-19 response classifications.");
  }
  console.log("SELF-TEST PASSED: Recent catalogue, comma-separated type-10/type-19 batches, and response classifications.");
}

function parseIds(argv) {
  if (argv.includes("--self-test")) return [];
  const ids = [...new Set(argv.map((value) => value.trim()))];
  if (!ids.length) {
    throw new Error("Supply one or more numeric target IDs. Example: node scripts/probe-boomlings-id-lookup.mjs 153529137");
  }
  if (ids.length > 10 || ids.some((id) => !/^\d{1,12}$/.test(id) || id === "0")) {
    throw new Error("Supply 1 to 10 positive numeric target IDs per run.");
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

async function probeIdList(ids, type, role) {
  const { response, text } = await post(buildBody(ids.join(","), type));
  return {
    role,
    lookupType: type,
    requestedLevelIds: ids,
    httpStatus: response.status,
    ...parseIdListResponse(text, response.status, ids),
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

function networkErrorResult(step, error, ids) {
  return {
    step,
    ...(ids ? { requestedLevelIds: ids } : {}),
    diagnosis: "network-or-runtime-error",
    error: String(error).slice(0, 220),
    cause: String(error?.cause?.code || error?.cause?.message || "").slice(0, 120)
  };
}

function delay() {
  return new Promise((resolve) => setTimeout(resolve, REQUEST_DELAY_MS));
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--self-test")) return selfTest();
  const targetIds = parseIds(argv);

  console.log("Read-only Boomlings ID-list diagnostic.");
  console.log("It checks the Recent catalogue, tests type=10 with three comma-separated live IDs, and then tries type=19 only if type=10 is inconclusive.");
  console.log("Target IDs are queried only after one lookup type returns every live control ID.");
  console.log("No player credentials, archive credentials, database writes, cooldown changes, or download-count increments are used.");

  let recent;
  try {
    recent = await probeRecentCatalogue();
    console.log("RESULT " + JSON.stringify({ step: "recent-catalogue-control", ...recent }));
  } catch (error) {
    console.log("RESULT " + JSON.stringify(networkErrorResult("recent-catalogue-control", error)));
    console.log("RESULT " + JSON.stringify({
      step: "target-checks",
      diagnosis: "skipped-because-no-live-control-ids-could-be-established"
    }));
    return;
  }

  if (recent.diagnosis !== "recent-control-ids-found") {
    console.log("RESULT " + JSON.stringify({
      step: "target-checks",
      diagnosis: "skipped-because-recent-catalogue-did-not-provide-three-control-ids"
    }));
    return;
  }

  const controlIds = recent.controlLevelIds;
  await delay();

  let workingType = null;
  for (const type of [10, 19]) {
    if (type === 19) {
      console.log("INFO type=10 did not verify all controls; testing documented type=19 alternative.");
      await delay();
    }

    let result;
    try {
      result = await probeIdList(controlIds, type, "control");
      console.log("RESULT " + JSON.stringify({ step: type === 10 ? "type-10-batch-control" : "type-19-batch-control", ...result }));
    } catch (error) {
      console.log("RESULT " + JSON.stringify(networkErrorResult(type === 10 ? "type-10-batch-control" : "type-19-batch-control", error, controlIds)));
      return;
    }

    if (isHardStop(result.diagnosis)) {
      console.log("RESULT " + JSON.stringify({
        step: "target-checks",
        diagnosis: "skipped-after-endpoint-or-response-error",
        failedLookupType: type
      }));
      return;
    }

    if (result.diagnosis === "all-requested-ids-found") {
      workingType = type;
      break;
    }
  }

  if (!workingType) {
    console.log("RESULT " + JSON.stringify({
      step: "target-checks",
      diagnosis: "skipped-because-neither-type-10-nor-type-19-verified-all-live-controls"
    }));
    return;
  }

  const targets = targetIds.filter((id) => !controlIds.includes(id));
  if (!targets.length) {
    console.log("RESULT " + JSON.stringify({
      step: "target-checks",
      diagnosis: "no-distinct-target-ids-supplied",
      verifiedLookupType: workingType
    }));
    return;
  }

  const combinedIds = [...controlIds, ...targets];
  await delay();
  try {
    const result = await probeIdList(combinedIds, workingType, "control-plus-targets");
    console.log("RESULT " + JSON.stringify({
      step: "target-batch-lookup",
      ...result,
      verifiedControlLevelIds: controlIds,
      targetLevelIds: targets,
      foundTargetIds: targets.filter((id) => result.foundIds?.includes(id)),
      notReturnedTargetIds: targets.filter((id) => result.missingIds?.includes(id)),
      controlIdsStillFound: controlIds.every((id) => result.foundIds?.includes(id))
    }));
    if (!controlIds.every((id) => result.foundIds?.includes(id))) {
      console.log("RESULT " + JSON.stringify({
        step: "target-interpretation",
        diagnosis: "inconclusive-because-control-ids-were-not-all-returned-with-targets"
      }));
      return;
    }
    console.log("RESULT " + JSON.stringify({
      step: "target-interpretation",
      diagnosis: "valid-batch-response-controls-confirmed",
      verifiedLookupType: workingType,
      note: "A target listed in notReturnedTargetIds was omitted from a valid response; this is not proof of deletion."
    }));
  } catch (error) {
    console.log("RESULT " + JSON.stringify(networkErrorResult("target-batch-lookup", error, combinedIds)));
    console.log("RESULT " + JSON.stringify({
      step: "target-interpretation",
      diagnosis: "inconclusive-because-target-batch-request-failed"
    }));
  }
}

await main();
