// Read-only control probe for the official getGJLevels21.php type=10 ID lookup.
// Always checks the documented example level 128 as a control, then each supplied ID.
// Sends no player credentials, does not contact the archive API, and makes no database writes.
const ENDPOINT = "https://www.boomlings.com/database/getGJLevels21.php";
const COMMON_SECRET = "Wmfd2893gb7";
const CONTROL_ID = "128";
const REQUEST_DELAY_MS = 3_000;

function buildBody(id, type = 10) {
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
    str: id
  });
}

function parseLookupResponse(responseText, httpStatus, requestedId) {
  const text = String(responseText ?? "");
  if (httpStatus === 403 && /error code:\\s*1005|error\\s*1005/i.test(text)) {
    return { diagnosis: "cloudflare-asn-block-1005", marker: "http-403" };
  }
  if (httpStatus === 403) return { diagnosis: "http-403-not-classified", marker: "http-403" };
  if (httpStatus === 429 || /error code:\\s*1015|error\\s*1015/i.test(text)) {
    return { diagnosis: "rate-limited", marker: "http-429-or-1015" };
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { diagnosis: "http-error", marker: "http-" + httpStatus };
  }
  if (text.trim() === "-1") {
    return { diagnosis: "game-server-returned-minus-one", marker: "-1" };
  }
  if (!text.trim()) return { diagnosis: "empty-response", marker: "empty" };

  const sections = text.split("#");
  if (sections.length < 5) {
    return { diagnosis: "unexpected-response", marker: "malformed", responsePrefix: text.slice(0, 100) };
  }

  const pageInfo = (sections[3] || "").split(":");
  if (pageInfo.length < 3 || pageInfo.slice(0, 3).some((part) => !/^\\d+$/.test(part))) {
    return { diagnosis: "unexpected-response", marker: "invalid-page-info", responsePrefix: text.slice(0, 100) };
  }

  const returnedIds = [];
  for (const record of (sections[0] || "").split("|")) {
    const match = /^1:(\\d+):/.exec(record);
    if (match) returnedIds.push(match[1]);
  }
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
  const body = buildBody("128");
  if (body.get("secret") !== COMMON_SECRET || body.get("type") !== "10" ||
      body.get("str") !== "128" || body.get("gameVersion") !== "22" ||
      body.get("binaryVersion") !== "51") {
    throw new Error("Self-test failed: type-10 request body.");
  }
  const fixture = "1:128:2:Example:3::4:abc|1:129:2:Example 2:3::4:def#129:User:123##2:0:10#hash";
  const found = parseLookupResponse(fixture, 200, "128");
  const missing = parseLookupResponse(fixture, 200, "777");
  const rejected = parseLookupResponse("-1", 200, "128");
  if (found.diagnosis !== "requested-id-found" ||
      missing.diagnosis !== "valid-list-without-requested-id" ||
      rejected.diagnosis !== "game-server-returned-minus-one") {
    throw new Error("Self-test failed: type-10 response classification.");
  }
  console.log("SELF-TEST PASSED: type-10 request fields and response classifications.");
}

function parseIds(argv) {
  if (argv.includes("--self-test")) return [];
  const values = argv.filter((value) => value !== "--control");
  const ids = [...new Set(values.map((value) => value.trim()))];
  if (!ids.length) throw new Error("Supply one or more numeric level IDs. Example: node scripts/probe-boomlings-id-lookup.mjs 153529137");
  if (ids.length > 19 || ids.some((id) => !/^\\d{1,12}$/.test(id) || id === "0")) {
    throw new Error("Supply 1 to 19 positive numeric level IDs.");
  }
  return ids;
}

async function probe(id) {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "User-Agent": "",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: buildBody(id),
    redirect: "follow",
    signal: AbortSignal.timeout(25_000)
  });
  const text = await response.text();
  return {
    requestedLevelId: id,
    httpStatus: response.status,
    ...parseLookupResponse(text, response.status, id),
    responseBytes: Buffer.byteLength(text)
  };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--self-test")) return selfTest();
  const ids = parseIds(argv);
  const checks = [CONTROL_ID, ...ids.filter((id) => id !== CONTROL_ID)];
  console.log("Read-only Boomlings type-10 lookup probe.");
  console.log("The documented control ID 128 is always checked first.");
  console.log("No player credentials, archive credentials, database writes, or download-count increments are used.");

  for (let index = 0; index < checks.length; index += 1) {
    const id = checks[index];
    try {
      const result = await probe(id);
      console.log("RESULT " + JSON.stringify(result));
    } catch (error) {
      console.log("RESULT " + JSON.stringify({
        requestedLevelId: id,
        diagnosis: "network-or-runtime-error",
        error: String(error).slice(0, 220),
        cause: String(error?.cause?.code || error?.cause?.message || "").slice(0, 120)
      }));
    }
    if (index + 1 < checks.length) {
      await new Promise((resolve) => setTimeout(resolve, REQUEST_DELAY_MS));
    }
  }
}

await main();
