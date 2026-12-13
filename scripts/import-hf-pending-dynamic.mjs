// Dynamically recover only missing playable data for existing GDLA queue rows.
// Uses the lightweight public metadata snapshots to locate the relevant full-data shards,
// then streams only shards that contain queued IDs. Never imports the entire 62.8 GB corpus,
// never creates new queue entries, and never uploads to Internet Archive.
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { gunzipSync, gzipSync, unzipSync, inflateSync, inflateRawSync } from "node:zlib";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const HEADERS = {
  apikey: SUPABASE_KEY || "",
  ...(SUPABASE_KEY && !SUPABASE_KEY.startsWith("sb_secret_") ? { authorization: "Bearer " + SUPABASE_KEY } : {}),
  accept: "application/json",
  "content-type": "application/json",
};
const PAGE_SIZE = 1000;
const MAX_QUEUE_ROWS = 10000;
const MAX_RAW_LEVEL_BYTES = 32 * 1024 * 1024;
const UPDATE_DELAY_MS = 250;

const DATASETS = [
  {
    key: "2026_50k_rated",
    metadataPath: "2026_50k_rated_nodata/2026_50k_rated_nodata.jsonl",
    fullFolder: "2026_50k_rated",
    shardPrefix: "levels-v2-",
    shardCount: 39,
  },
  {
    key: "2024_300k",
    metadataPath: "2024_300k_nodata/2024_300k_nodata.jsonl",
    fullFolder: "2024_300k",
    shardPrefix: "levels-v1-",
    shardCount: 66,
  },
];
const HF_BASE = "https://huggingface.co/datasets/yusp48/geometry-dash-levels/resolve/main/";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shardForPosition(position, starts) {
  let low = 0;
  let high = starts.length - 1;
  let answer = -1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (starts[mid].position <= position) {
      answer = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return answer < 0 ? null : starts[answer].shard;
}

function decodeDatasetLevel(encoded) {
  if (typeof encoded !== "string" || encoded.length < 20 || encoded.length > 48_000_000) {
    throw new Error("Dataset level string is missing or outside the compressed-size safety limit.");
  }
  const bytes = gunzipSync(Buffer.from(encoded, "base64url"), {
    maxOutputLength: MAX_RAW_LEVEL_BYTES,
  });
  const raw = bytes.toString("utf8");
  if (bytes.byteLength < 20 || !raw.includes(",") || !raw.includes(";")) {
    throw new Error("Decoded dataset level string failed structural validation.");
  }
  return { raw, bytes };
}

function decodeRetroDatasetLevel(encoded) {
  if (typeof encoded !== "string" || encoded.length < 20 || encoded.length > 24_000_000) {
    throw new Error("Retro dataset level string is missing or outside the compressed-size safety limit.");
  }
  if (encoded.includes(",") && encoded.includes(";")) {
    const bytes = Buffer.from(encoded, "utf8");
    if (bytes.byteLength <= MAX_RAW_LEVEL_BYTES) return { raw: encoded, bytes };
  }
  const packed = Buffer.from(encoded, "base64url");
  const decoders = [gunzipSync, unzipSync, inflateSync, inflateRawSync];
  let lastError;
  for (const decompress of decoders) {
    try {
      const bytes = decompress(packed, { maxOutputLength: MAX_RAW_LEVEL_BYTES });
      const raw = bytes.toString("utf8");
      if (bytes.byteLength >= 20 && raw.includes(",") && raw.includes(";")) return { raw, bytes };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error("Retro dataset level string could not be decoded and validated: " + String(lastError || "unknown encoding").slice(0, 160));
}

async function supabaseRead(path, offset, limit) {
  const url = new URL("/rest/v1/" + path, SUPABASE_URL);
  const response = await fetch(url, {
    headers: {
      ...HEADERS,
      "range-unit": "items",
      range: offset + "-" + (offset + limit - 1),
    },
    signal: AbortSignal.timeout(60_000),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error("Supabase read HTTP " + response.status + ": " + body.slice(0, 350));
  }
  const rows = body ? JSON.parse(body) : [];
  if (!Array.isArray(rows)) throw new Error("Supabase returned a non-array queue page.");
  return rows;
}

async function readPendingMissingData() {
  const rows = [];
  for (let offset = 0; offset < MAX_QUEUE_ROWS; offset += PAGE_SIZE) {
    const params = new URLSearchParams({
      select: "level_id,title,likes,submitted_at,metadata_json",
      status: "eq.pending",
      level_data: "is.null",
      order: "level_id.asc",
      limit: String(PAGE_SIZE),
    });
    const page = await supabaseRead("levels?" + params.toString(), offset, PAGE_SIZE);
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  const byId = new Map();
  for (const row of rows) {
    const id = String(row.level_id ?? "");
    if (!/^\d{1,12}$/.test(id)) continue;
    byId.set(id, row);
  }
  if (byId.size !== rows.length) {
    console.log("NOTE: ignored " + (rows.length - byId.size) + " malformed or duplicate queue rows.");
  }
  return byId;
}

async function scanMetadata(dataset, targetIds) {
  const url = HF_BASE + dataset.metadataPath;
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    redirect: "follow",
    signal: AbortSignal.timeout(20 * 60 * 1000),
  });
  if (!response.ok || !response.body) {
    throw new Error(dataset.key + " metadata HTTP " + response.status + ".");
  }

  const reader = createInterface({
    input: Readable.fromWeb(response.body),
    crlfDelay: Infinity,
  });
  const positions = new Map();
  const targetPositions = new Map();
  let rowIndex = 0;
  for await (const line of reader) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      throw new Error(dataset.key + " metadata contains invalid JSONL at row " + rowIndex + ".");
    }
    const id = String(row.level_id ?? row.id ?? "");
    if (id) positions.set(id, rowIndex);
    if (targetIds.has(id)) targetPositions.set(id, rowIndex);
    rowIndex++;
  }
  console.log(dataset.key + ": scanned " + rowIndex.toLocaleString("en-US") +
    " metadata rows; found " + targetPositions.size + " pending queue IDs.");
  return { positions, targetPositions, rowCount: rowIndex };
}

async function readShardFirstId(dataset, shard) {
  const file = dataset.shardPrefix + String(shard).padStart(5, "0") + ".jsonl";
  const url = HF_BASE + dataset.fullFolder + "/" + file;
  const response = await fetch(url, {
    headers: { range: "bytes=0-4095" },
    redirect: "follow",
    signal: AbortSignal.timeout(45_000),
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (response.status !== 206 || !response.body) {
    await response.body?.cancel();
    throw new Error(dataset.key + " shard " + shard + " range request returned HTTP " +
      response.status + "; refusing to download an entire shard just to inspect its header.");
  }
  const prefix = await response.text();
  const match = prefix.match(/"level_id"\s*:\s*"?([0-9]+)"?/);
  if (!match) throw new Error(dataset.key + " shard " + shard + " did not expose its first level ID.");
  return match[1];
}

async function mapDatasetShards(dataset, metadata, targetIds) {
  const starts = [];
  for (let shard = 0; shard < dataset.shardCount; shard++) {
    const firstId = await readShardFirstId(dataset, shard);
    if (!firstId) continue;
    const position = metadata.positions.get(firstId);
    if (position === undefined) {
      throw new Error(dataset.key + " shard " + shard + " first ID " + firstId +
        " is absent from the matching metadata snapshot; shard/metadata versions may differ.");
    }
    starts.push({ shard, position, firstId });
    if (shard % 10 === 0) console.log(dataset.key + ": mapped shard " + shard + " start row " + position + ".");
    await sleep(100);
  }
  starts.sort((a, b) => a.shard - b.shard);
  for (let i = 1; i < starts.length; i++) {
    if (starts[i].position <= starts[i - 1].position) {
      throw new Error(dataset.key + " shard starts are not strictly increasing; refusing unsafe row mapping.");
    }
  }

  const byShard = new Map();
  for (const [id, position] of metadata.targetPositions) {
    if (!targetIds.has(id)) continue;
    const shard = shardForPosition(position, starts);
    if (shard === null) continue;
    if (!byShard.has(shard)) byShard.set(shard, new Set());
    byShard.get(shard).add(id);
  }
  const candidates = [...byShard.entries()]
    .map(([shard, ids]) => ({ shard, ids }))
    .sort((a, b) => a.shard - b.shard);
  console.log(dataset.key + ": " + candidates.length + " full-data shard(s) contain " +
    candidates.reduce((sum, item) => sum + item.ids.size, 0) + " target ID(s).");
  return candidates;
}

async function patchImported(row, raw, source, dataset, shard = null) {
  let metadata = row.metadata_json ?? {};
  if (typeof metadata === "string") {
    try { metadata = JSON.parse(metadata || "{}"); } catch { metadata = {}; }
  }
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) metadata = {};
  const digest = createHash("sha256").update(raw, "utf8").digest("hex");
  const nextMetadata = {
    ...metadata,
    dataSource: source,
    dataSourceSnapshot: dataset,
    dataSourceShard: shard,
    dataSourceImportedAt: new Date().toISOString(),
    dataSourceLevelSha256: digest,
  };
  const rpcUrl = new URL("/rest/v1/rpc/gdla_import_verified_level", SUPABASE_URL);
  const rpcResponse = await fetch(rpcUrl, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({
      p_level_id: String(row.level_id),
      p_level_data: raw,
      p_metadata: nextMetadata,
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const rpcBody = await rpcResponse.text();
  if (rpcResponse.ok) {
    return rpcBody ? JSON.parse(rpcBody) === true : false;
  }

  // Allow the workflow to operate during the first migration/deployment race.
  // Once the RPC exists, large writes use its scoped 60-second timeout.
  if (!rpcBody.includes("PGRST202")) {
    throw new Error("Supabase RPC import HTTP " + rpcResponse.status + ": " + rpcBody.slice(0, 300));
  }

  const url = new URL("/rest/v1/levels", SUPABASE_URL);
  url.search = new URLSearchParams({
    level_id: "eq." + String(row.level_id),
    status: "eq.pending",
    level_data: "is.null",
  }).toString();
  const response = await fetch(url, {
    method: "PATCH",
    headers: { ...HEADERS, prefer: "return=representation" },
    body: JSON.stringify({
      level_data: raw,
      metadata_json: nextMetadata,
      last_checked_at: null,
      last_error: null,
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error("Supabase import fallback HTTP " + response.status + ": " + body.slice(0, 300));
  }
  const updated = body ? JSON.parse(body) : [];
  return Array.isArray(updated) && updated.length === 1;
}

async function importShard(dataset, candidate, queueById, remainingIds, counts) {
  const file = dataset.shardPrefix + String(candidate.shard).padStart(5, "0") + ".jsonl";
  const url = HF_BASE + dataset.fullFolder + "/" + file;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      console.log("Streaming " + dataset.key + " shard " + candidate.shard +
        "; matching targets=" + candidate.ids.size + "; global remaining=" + remainingIds.size + ".");
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        redirect: "follow",
        signal: AbortSignal.timeout(90 * 60 * 1000),
      });
      if (!response.ok || !response.body) {
        throw new Error("Full shard HTTP " + response.status + ": " + (await response.text()).slice(0, 240));
      }
      const reader = createInterface({
        input: Readable.fromWeb(response.body),
        crlfDelay: Infinity,
      });
      let rows = 0;
      let matched = 0;
      for await (const line of reader) {
        if (!line.trim()) continue;
        let source;
        try { source = JSON.parse(line); } catch { continue; }
        rows++;
        const id = String(source.level_id ?? "");
        if (!candidate.ids.has(id) || !remainingIds.has(id)) continue;
        const queueRow = queueById.get(id);
        if (!queueRow) {
          remainingIds.delete(id);
          continue;
        }
        matched++;
        let decoded;
        try {
          decoded = decodeDatasetLevel(source.level_string);
        } catch (error) {
          counts.skipped++;
          console.log("SKIP " + id + ": source string could not be validated: " +
            String(error?.message || error).slice(0, 180) + "; another snapshot may contain a usable copy.");
          continue;
        }
        try {
          const updated = await patchImported(queueRow, decoded.raw, "yusp48/geometry-dash-levels", dataset.key, candidate.shard);
          remainingIds.delete(id);
          if (updated) {
            counts.imported++;
            console.log("IMPORTED " + id + " " + String(source.level_name || queueRow.title || "") +
              " raw_bytes=" + decoded.bytes.byteLength + " source=" + dataset.key + " shard=" + candidate.shard);
          } else {
            counts.skipped++;
            console.log("SKIP " + id + ": row is no longer pending without data; no overwrite made.");
          }
          await sleep(UPDATE_DELAY_MS);
        } catch (error) {
          counts.skipped++;
          console.log("IMPORT ERROR " + id + ": " + String(error?.message || error).slice(0, 180) +
            "; remaining eligible for another source or a later run.");
        }
      }
      counts.shards++;
      console.log("Finished " + dataset.key + " shard " + candidate.shard +
        ": rows=" + rows + ", matches=" + matched + ", still missing=" + remainingIds.size + ".");
      return;
    } catch (error) {
      lastError = error;
      const transient = /HTTP (408|425|429|500|502|503|504)|fetch failed|ECONNRESET|UND_ERR|TimeoutError/i.test(String(error));
      if (!transient || attempt === 2) break;
      const wait = 30_000 * (attempt + 1);
      console.log("Transient shard error; retrying in " + (wait / 1000) + "s: " + String(error).slice(0, 180));
      await sleep(wait);
    }
  }
  counts.failedShards++;
  console.log("FAILED " + dataset.key + " shard " + candidate.shard + ": " +
    String(lastError?.message || lastError).slice(0, 300));
}

async function importRetroDataset(queueById, remainingIds, counts) {
  const candidateIds = [...remainingIds]
    .filter((id) => /^\d{1,12}$/.test(id) && Number(id) < 11_000_000)
    .sort((a, b) => Number(a) - Number(b));
  if (!candidateIds.length) {
    console.log("Retro dataset: no remaining older queue IDs are eligible.");
    return;
  }

  console.log("Retro dataset: checking " + candidateIds.length + " remaining older queue IDs.");
  const batchSize = 20;
  for (let offset = 0; offset < candidateIds.length; offset += batchSize) {
    const ids = candidateIds.slice(offset, offset + batchSize).filter((id) => remainingIds.has(id));
    if (!ids.length) continue;

    const clauses = ids.map((id) => '"level_id"=' + id);
    const url = new URL("https://datasets-server.huggingface.co/filter");
    url.searchParams.set("dataset", "kuzheren/geometry-dash-retro-levels");
    url.searchParams.set("config", "default");
    url.searchParams.set("split", "train");
    url.searchParams.set("where", "(" + clauses.join(" OR ") + ")");
    url.searchParams.set("offset", "0");
    url.searchParams.set("length", String(Math.max(100, ids.length)));

    let result;
    let lastError;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const response = await fetch(url, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(90_000),
        });
        const body = await response.text();
        if (!response.ok) throw new Error("Retro dataset filter HTTP " + response.status + ": " + body.slice(0, 300));
        result = JSON.parse(body);
        if (!Array.isArray(result.rows)) throw new Error("Retro dataset filter did not return a rows array.");
        break;
      } catch (error) {
        lastError = error;
        const transient = /HTTP (408|425|429|500|502|503|504)|fetch failed|ECONNRESET|UND_ERR|TimeoutError/i.test(String(error));
        if (!transient || attempt === 4) break;
        const delay = 10_000 * (attempt + 1);
        console.log("Retro dataset query temporarily unavailable; retrying in " + (delay / 1000) + "s.");
        await sleep(delay);
      }
    }
    if (!result) {
      counts.retroQueryErrors++;
      console.log("RETRO QUERY FAILED for " + ids.length + " IDs: " + String(lastError?.message || lastError).slice(0, 240));
      continue;
    }

    const found = new Map();
    for (const item of result.rows) {
      const source = item?.row;
      const id = String(source?.level_id ?? "");
      if (!ids.includes(id) || !remainingIds.has(id) ||
          typeof source.level_string !== "string" ||
          (Array.isArray(item.truncated_cells) && item.truncated_cells.includes("level_string"))) continue;
      found.set(id, source);
    }

    for (const id of ids) {
      const source = found.get(id);
      if (!source) continue;
      const queueRow = queueById.get(id);
      if (!queueRow) {
        remainingIds.delete(id);
        continue;
      }
      let decoded;
      try {
        decoded = decodeRetroDatasetLevel(source.level_string);
      } catch (error) {
        counts.retroInvalid++;
        console.log("RETRO SKIP " + id + ": " + String(error?.message || error).slice(0, 200));
        continue;
      }
      try {
        const updated = await patchImported(
          queueRow,
          decoded.raw,
          "kuzheren/geometry-dash-retro-levels",
          "default/train via Hugging Face datasets-server filter",
          null,
        );
        remainingIds.delete(id);
        if (updated) {
          counts.retroImported++;
          console.log("RETRO IMPORTED " + id + " " + String(source.level_name || queueRow.title || "") +
            " raw_bytes=" + decoded.bytes.byteLength);
        } else {
          counts.skipped++;
          console.log("RETRO SKIP " + id + ": row is no longer pending without data; no overwrite made.");
        }
        await sleep(UPDATE_DELAY_MS);
      } catch (error) {
        counts.retroQueryErrors++;
        console.log("RETRO IMPORT ERROR " + id + ": " + String(error?.message || error).slice(0, 200));
      }
    }
    console.log("Retro dataset batch " + (Math.floor(offset / batchSize) + 1) + "/" +
      Math.ceil(candidateIds.length / batchSize) + ": found " + found.size + " playable backup(s).");
  }
}

function selfTest() {
  const starts = [
    { shard: 2, position: 0 },
    { shard: 5, position: 100 },
    { shard: 8, position: 250 },
  ];
  const cases = [[0, 2], [99, 2], [100, 5], [249, 5], [250, 8], [999, 8], [-1, null]];
  for (const [position, expected] of cases) {
    const actual = shardForPosition(position, starts);
    if (actual !== expected) throw new Error("Shard lookup failed for " + position + ": " + actual);
  }
  const fixture = "1,1,2,2;3,3,4,4;5,5,6,6;7,7,8,8;";
  const encoded = gzipSync(Buffer.from(fixture, "utf8")).toString("base64url");
  const decoded = decodeDatasetLevel(encoded);
  if (decoded.raw !== fixture) throw new Error("Level decode fixture did not round-trip.");
  const retroDecoded = decodeRetroDatasetLevel(encoded);
  if (retroDecoded.raw !== fixture) throw new Error("Retro dataset gzip decoder fixture did not round-trip.");
  if (decodeRetroDatasetLevel(fixture).raw !== fixture) throw new Error("Retro dataset plain-string fixture failed.");
  console.log("SELF-TEST PASSED: metadata position to shard lookup and compressed level decoding.");
}

async function main() {
  if (process.argv.includes("--self-test")) return selfTest();
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SECRET_KEY.");
  }
  const queueById = await readPendingMissingData();
  const remainingIds = new Set(queueById.keys());
  if (!remainingIds.size) {
    console.log("No pending rows currently need playable data.");
    return;
  }
  console.log("Pending rows needing playable data: " + remainingIds.size);

  const counts = { imported: 0, skipped: 0, shards: 0, failedShards: 0, retroImported: 0, retroInvalid: 0, retroQueryErrors: 0 };
  for (const dataset of DATASETS) {
    if (!remainingIds.size) break;
    console.log("\n=== " + dataset.key + " ===");
    const metadata = await scanMetadata(dataset, remainingIds);
    const candidates = await mapDatasetShards(dataset, metadata, remainingIds);
    for (const candidate of candidates) {
      if (!remainingIds.size) break;
      await importShard(dataset, candidate, queueById, remainingIds, counts);
    }
  }
  if (remainingIds.size) {
    console.log("\n=== kuzheren/geometry-dash-retro-levels ===");
    await importRetroDataset(queueById, remainingIds, counts);
  }

  console.log("\nDYNAMIC HF IMPORT SUMMARY " + JSON.stringify({
    queueRows: queueById.size,
    imported: counts.imported,
    skipped: counts.skipped,
    fullDataShardsScanned: counts.shards,
    failedShards: counts.failedShards,
    retroImported: counts.retroImported,
    retroInvalid: counts.retroInvalid,
    retroQueryErrors: counts.retroQueryErrors,
    missingDataRowsStillUnmatched: remainingIds.size,
    note: "Only existing pending rows with NULL level_data were eligible. No new queue entries or Internet Archive uploads were made.",
  }));
}

await main();
