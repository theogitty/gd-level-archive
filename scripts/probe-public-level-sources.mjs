// Read-only probe of public Geometry Dash level-data sources.
// No database writes; requests are deliberately rate-limited.
import fs from "node:fs";
import { gunzipSync, inflateSync, inflateRawSync } from "node:zlib";

const archiveRows = JSON.parse(fs.readFileSync("migration/d1-export.json", "utf8")).rows;
const historyIndex = JSON.parse(fs.readFileSync("migration/gdhistory-downloads.json", "utf8"));
const historyIds = new Set((historyIndex.downloads || []).map(x => String(x.id)));
const unmatched = archiveRows
  .filter(row => row.status === "pending" && !row.level_data && !historyIds.has(String(row.level_id)))
  .sort((a, b) => Number(b.submitted_at || 0) - Number(a.submitted_at || 0));
const ids = [...new Set(["57127517", ...unmatched.slice(0, 4).map(x => String(x.level_id))])].slice(0, 5);

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function decodeMaybe(value) {
  if (typeof value !== "string" || value.length < 20) return null;
  let normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  normalized += "=".repeat((4 - normalized.length % 4) % 4);
  const bytes = Buffer.from(normalized, "base64");
  for (const decode of [gunzipSync, inflateSync, inflateRawSync]) {
    try {
      const text = decode(bytes, { maxOutputLength: 64 * 1024 * 1024 }).toString("utf8");
      if (text.length > 10 && text.includes(";")) return text;
    } catch {}
  }
  return null;
}
function extractGdProxyLevel(body) {
  const section = String(body).split("#", 1)[0];
  const parts = section.split(":");
  for (let i = 0; i < parts.length - 1; i++) {
    if (parts[i] === "4") return decodeMaybe(parts[i + 1]);
  }
  return null;
}

async function probeGdBrowser(id) {
  const url = "https://gdbrowser.com/api/level/" + encodeURIComponent(id) + "?download=true";
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(20000)
    });
    const text = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch {}
    const data = parsed && (parsed.data || parsed.levelData || parsed.level_string || parsed.levelString);
    const decoded = decodeMaybe(data);
    return {
      source: "GDBrowser download=true",
      id,
      http: response.status,
      bodyBytes: Buffer.byteLength(text),
      responseType: typeof parsed,
      responseKeys: parsed && typeof parsed === "object" ? Object.keys(parsed).slice(0, 24) : [],
      dataField: typeof data,
      dataLength: typeof data === "string" ? data.length : 0,
      playableData: Boolean(decoded),
      decodedCharacters: decoded ? decoded.length : 0,
      error: parsed?.error || (typeof parsed === "string" ? parsed.slice(0, 100) : null)
    };
  } catch (error) {
    return { source: "GDBrowser download=true", id, error: String(error).slice(0, 180) };
  }
}



async function probeOfficialHost(id, host) {
  const url = "https://" + host + "/database/downloadGJLevel22.php";
  try {
    const body = new URLSearchParams({ levelID: id, secret: "Wmfd2893gb7", binaryVersion: "51" });
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/plain" },
      body,
      signal: AbortSignal.timeout(15000)
    });
    const text = await response.text();
    const decoded = extractGdProxyLevel(text);
    return {
      source: "Official endpoint host " + host,
      id,
      http: response.status,
      bodyBytes: Buffer.byteLength(text),
      playableData: Boolean(decoded),
      decodedCharacters: decoded ? decoded.length : 0,
      responsePrefix: text.slice(0, 100).replace(/[^\\x20-\\x7E]/g, "?")
    };
  } catch (error) {
    return {
      source: "Official endpoint host " + host,
      id,
      error: String(error).slice(0, 180),
      cause: String(error?.cause?.code || error?.cause?.message || "").slice(0, 100)
    };
  }
}

async function probeOfficial(id) {
  const url = "https://www.boomlings.com/database/downloadGJLevel22.php";
  try {
    const body = new URLSearchParams({ levelID: id, secret: "Wmfd2893gb7", binaryVersion: "51" });
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/plain" },
      body,
      signal: AbortSignal.timeout(20000)
    });
    const text = await response.text();
    const decoded = extractGdProxyLevel(text);
    return {
      source: "Official Boomlings endpoint (ordinary request)",
      id,
      http: response.status,
      bodyBytes: Buffer.byteLength(text),
      responsePrefix: text.slice(0, 90).replace(/[^\\x20-\\x7E]/g, "?"),
      playableData: Boolean(decoded),
      decodedCharacters: decoded ? decoded.length : 0
    };
  } catch (error) {
    return {
      source: "Official Boomlings endpoint (ordinary request)",
      id,
      error: String(error).slice(0, 180),
      cause: String(error?.cause?.code || error?.cause?.message || "").slice(0, 120)
    };
  }
}

async function probeGdProxy(id) {
  const url = "https://gdproxy.net/database/downloadGJLevel22.php";
  try {
    const body = new URLSearchParams({ levelID: id, secret: "Wmfd2893gb7", binaryVersion: "51" });
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/plain" },
      body,
      signal: AbortSignal.timeout(20000)
    });
    const text = await response.text();
    const decoded = extractGdProxyLevel(text);
    return {
      source: "GD Proxy (GDEX fallback)",
      id,
      http: response.status,
      bodyBytes: Buffer.byteLength(text),
      responsePrefix: text.slice(0, 90).replace(/[^\x20-\x7E]/g, "?"),
      playableData: Boolean(decoded),
      decodedCharacters: decoded ? decoded.length : 0
    };
  } catch (error) {
    return { source: "GD Proxy (GDEX fallback)", id, error: String(error).slice(0, 180) };
  }
}

console.log("Testing", ids.length, "IDs at low volume:", ids.join(", "));
const results = [];
for (const id of ids) {
  results.push(await probeGdBrowser(id));
  await wait(1800);
  results.push(await probeGdProxy(id));
  await wait(1800);
  results.push(await probeOfficial(id));
  await wait(1800);
  results.push(await probeOfficialHost(id, "boomlings.com"));
  await wait(1800);
  results.push(await probeOfficialHost(id, "robtopgames.org"));
  await wait(1800);
  results.push(await probeOfficialHost(id, "www.robtopgames.org"));
  await wait(1800);
}
console.log("PROBE_RESULTS " + JSON.stringify({
  testedIds: ids,
  results,
  summary: {
    gdbrowserPlayable: results.filter(x => x.source.startsWith("GDBrowser") && x.playableData).length,
    gdproxyPlayable: results.filter(x => x.source.startsWith("GD Proxy") && x.playableData).length,
    officialPlayable: results.filter(x => x.source.startsWith("Official Boomlings") && x.playableData).length,
    alternateOfficialPlayable: results.filter(x => x.source.startsWith("Official endpoint host") && x.playableData).length,
    totalAttempts: results.length
  }
}));
