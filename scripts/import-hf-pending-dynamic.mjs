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
const GMD_DATASET_BASE = "https://huggingface.co/datasets/moferryt/gd_prompt_to_level/resolve/main/";
const MIT_GMD_BACKUPS = [
  { id: "77236587", file: "Stereo Madness.gmd" },
  { id: "77236588", file: "Back on Track.gmd" },
  { id: "77236592", file: "Polargeist.gmd" },
  { id: "77236593", file: "Dry Out.gmd" },
  { id: "77237540", file: "Base After Base.gmd" },
  { id: "77237542", file: "Cant Let Go.gmd" },
  { id: "77237545", file: "Jumper.gmd" },
  { id: "77237548", file: "Cycles.gmd" },
];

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

function decodeXmlEntities(value) {
  return String(value)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)));
}

function parsePlistXml(xml) {
  if (typeof xml !== "string" || xml.length > 20 * 1024 * 1024) {
    throw new Error("GMD plist XML is missing or exceeds the 20 MB safety limit.");
  }
  const tokens = xml.match(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<[^>]+>|[^<]+/g) || [];
  let index = 0;

  function nextMeaningful() {
    while (index < tokens.length) {
      const token = tokens[index++];
      if (token.startsWith("<!--") || token.startsWith("<?") || token.startsWith("<!")) continue;
      if (!token.startsWith("<") && !token.trim()) continue;
      return token;
    }
    return "";
  }

  function peekMeaningful() {
    const saved = index;
    const token = nextMeaningful();
    index = saved;
    return token;
  }

  function readScalarContent(expectedTag) {
    let text = "";
    while (index < tokens.length) {
      const token = tokens[index++];
      if (token === "</" + expectedTag + ">") return decodeXmlEntities(text);
      if (token.startsWith("<!--") || token.startsWith("<?")) continue;
      if (token.startsWith("<")) throw new Error("Unexpected nested XML inside plist <" + expectedTag + ">.");
      text += token;
    }
    throw new Error("Unterminated plist <" + expectedTag + ">.");
  }

  function readScalar(expectedTag) {
    const open = nextMeaningful();
    const match = open.match(/^<([A-Za-z]+)(?:\s[^>]*)?>$/);
    if (!match || match[1] !== expectedTag) {
      throw new Error("Expected plist <" + expectedTag + "> but found " + open.slice(0, 80) + ".");
    }
    return readScalarContent(expectedTag);
  }

  function parseValue() {
    const open = nextMeaningful();
    if (!open) throw new Error("Unexpected end of GMD plist.");
    if (open === "<dict>") {
      const object = {};
      while (peekMeaningful() !== "</dict>") {
        if (!peekMeaningful()) throw new Error("Unterminated plist dictionary.");
        const key = readScalar("key");
        if (Object.hasOwn(object, key)) throw new Error("Duplicate plist dictionary key: " + key);
        object[key] = parseValue();
      }
      nextMeaningful();
      return object;
    }
    if (open === "<array>") {
      const values = [];
      while (peekMeaningful() !== "</array>") {
        if (!peekMeaningful()) throw new Error("Unterminated plist array.");
        values.push(parseValue());
      }
      nextMeaningful();
      return values;
    }
    if (open === "<true/>" || open === "<true />") return true;
    if (open === "<false/>" || open === "<false />") return false;
    const match = open.match(/^<([A-Za-z]+)(?:\s[^>]*)?>$/);
    if (!match) throw new Error("Unexpected plist token: " + open.slice(0, 80));
    const tag = match[1];
    if (!["string", "integer", "real", "date", "data", "key"].includes(tag)) {
      throw new Error("Unsupported plist value tag: " + tag);
    }
    const value = readScalarContent(tag);
    if (tag === "integer") {
      const number = Number(value);
      return Number.isSafeInteger(number) ? number : value;
    }
    if (tag === "real") {
      const number = Number(value);
      return Number.isFinite(number) ? number : value;
    }
    return value;
  }

  while (index < tokens.length) {
    const token = nextMeaningful();
    if (token === "<plist>" || /^<plist\s/.test(token)) continue;
    if (token === "</plist>") break;
    index--;
    return parseValue();
  }
  throw new Error("GMD plist did not contain a root dictionary or array.");
}

function parseGmdBackup(xml) {
  const root = parsePlistXml(xml);
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    throw new Error("GMD plist root is not a dictionary.");
  }
  const localLevels = root.LLM_01;
  if (localLevels && typeof localLevels === "object" && !Array.isArray(localLevels)) {
    const entry = Object.entries(localLevels).find(([key, value]) =>
      /^k_([0-9]+)$/.test(key) && value && typeof value === "object" && !Array.isArray(value)
    );
    if (!entry) throw new Error("GDEX plist contains no level entry.");
    const id = entry[0].slice(2);
    const detail = entry[1];
    if (typeof detail.k4 !== "string") throw new Error("GDEX plist is missing its full k4 level string.");
    return { id, name: String(detail.k2 || ""), encodedLevelString: detail.k4, format: "GDEX" };
  }

  const detail = root.root && typeof root.root === "object" ? root.root : root;
  const id = String(detail.k1 ?? "").trim();
  if (typeof detail.k4 !== "string") throw new Error("GMD plist is neither GDEX nor GDShare format with k4 level data.");
  return { id, name: String(detail.k2 || ""), encodedLevelString: detail.k4, format: "GDShare" };
}

function decodeGmdLevelString(encoded) {
  const value = String(encoded || "").trim();
  let bytes;
  if (value.startsWith("H4")) {
    bytes = gunzipSync(Buffer.from(value, "base64url"), { maxOutputLength: MAX_RAW_LEVEL_BYTES });
  } else if (value.startsWith("eJ")) {
    bytes = inflateSync(Buffer.from(value, "base64url"), { maxOutputLength: MAX_RAW_LEVEL_BYTES });
  } else {
    bytes = Buffer.from(value, "utf8");
  }
  if (bytes.byteLength < 20 || bytes.byteLength > MAX_RAW_LEVEL_BYTES) {
    throw new Error("Decoded GMD level string is empty or outside the 32 MiB safety limit.");
  }
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (!raw.includes(",") || !raw.includes(";")) throw new Error("Decoded GMD level string failed structural validation.");
  return { raw, bytes };
}

async function importMitGmdBackups(queueById, remainingIds, counts) {
  const targets = MIT_GMD_BACKUPS.filter((item) => remainingIds.has(item.id));
  if (!targets.length) {
    console.log("MIT GMD backups: no remaining matching pending IDs.");
    return;
  }
  console.log("MIT GMD backups: checking " + targets.length + " matching pending level(s).");
  for (const item of targets) {
    const url = GMD_DATASET_BASE + encodeURIComponent(item.file);
    try {
      const response = await fetch(url, {
        headers: { accept: "application/octet-stream" },
        redirect: "follow",
        signal: AbortSignal.timeout(90_000),
      });
      if (!response.ok) throw new Error("GMD source HTTP " + response.status);
      const declared = Number(response.headers.get("content-length") || 0);
      if (declared > 20 * 1024 * 1024) throw new Error("GMD backup exceeds the 20 MB file-size limit.");
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.byteLength > 20 * 1024 * 1024) throw new Error("GMD backup exceeds the 20 MB file-size limit.");
      const parsed = parseGmdBackup(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (parsed.id !== item.id) throw new Error("GMD file ID " + parsed.id + " does not match manifest ID " + item.id + ".");
      const decoded = decodeGmdLevelString(parsed.encodedLevelString);
      const queueRow = queueById.get(item.id);
      if (!queueRow) {
        remainingIds.delete(item.id);
        continue;
      }
      const updated = await patchImported(
        queueRow,
        decoded.raw,
        "moferryt/gd_prompt_to_level (MIT)",
        "MIT-licensed GMD backup: " + item.file,
        null,
      );
      remainingIds.delete(item.id);
      if (updated) {
        counts.gmdImported++;
        console.log("GMD IMPORTED " + item.id + " " + (parsed.name || queueRow.title || item.file) +
          " raw_bytes=" + decoded.bytes.byteLength + " format=" + parsed.format);
      } else {
        counts.skipped++;
        console.log("GMD SKIP " + item.id + ": row is no longer pending without data; no overwrite made.");
      }
      await sleep(UPDATE_DELAY_MS);
    } catch (error) {
      counts.gmdErrors++;
      console.log("GMD SOURCE ERROR " + item.id + " " + item.file + ": " +
        String(error?.message || error).slice(0, 220));
    }
  }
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
  const gmd = parseGmdBackup(
    '<?xml version="1.0"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>LLM_01</key>\n  <dict>\n    <key>k_128</key>\n    <dict>\n      <key>k2</key><string>Probe &amp; Test</string>\n      <key>k4</key><string>' +
    encoded + '</string>\n    </dict>\n  </dict>\n</dict>\n</plist>'
  );
  if (gmd.id !== "128" || gmd.name !== "Probe & Test" || decodeGmdLevelString(gmd.encodedLevelString).raw !== fixture) {
    throw new Error("GDEX plist parser self-test failed: " + JSON.stringify({ id: gmd.id, name: gmd.name }));
  }
  const gdshare = parseGmdBackup(
    '<plist><dict><key>k1</key><string>128</string><key>k2</key><string>Probe</string><key>k4</key><string>' +
    encoded + '</string></dict></plist>'
  );
  if (gdshare.id !== "128" || gdshare.format !== "GDShare") throw new Error("GDShare plist parser self-test failed.");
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

  const counts = { imported: 0, skipped: 0, shards: 0, failedShards: 0, retroImported: 0, retroInvalid: 0, retroQueryErrors: 0, gmdImported: 0, gmdErrors: 0 };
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
    console.log("\n=== moferryt/gd_prompt_to_level (MIT) ===");
    await importMitGmdBackups(queueById, remainingIds, counts);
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
    gmdImported: counts.gmdImported,
    gmdErrors: counts.gmdErrors,
    missingDataRowsStillUnmatched: remainingIds.size,
    note: "Only existing pending rows with NULL level_data were eligible. No new queue entries or Internet Archive uploads were made.",
  }));
}

await main();
