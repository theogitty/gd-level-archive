// Read-only compatibility probe based on Cvolton/GDHistory-Downloader.
// This intentionally mirrors its direct Geometry Dash client request format.
// It does not import data, modify Supabase, or upload to Internet Archive.
import fs from "node:fs";
import { gunzipSync, inflateSync, inflateRawSync } from "node:zlib";

const rows = JSON.parse(fs.readFileSync("migration/d1-export.json", "utf8")).rows ?? [];
const missing = rows.find((row) => row.status === "pending" && !row.level_data);
const ids = [...new Set(["77240636", missing ? String(missing.level_id) : null].filter(Boolean))];

if (!ids.length) throw new Error("No queued IDs available for a read-only probe.");

function parsePairs(section, separator = ":") {
  const result = {};
  let index = 0;
  let lastKey = null;
  for (const item of section.split(separator)) {
    if (index % 2 === 0) {
      const key = Number.parseInt(item, 10);
      if (Number.isFinite(key)) {
        lastKey = key;
      } else {
        index -= 1;
        if (lastKey !== null) result[lastKey] = String(result[lastKey] ?? "") + separator + item;
      }
    } else if (lastKey !== null) {
      result[lastKey] = item;
    }
    index += 1;
  }
  return result;
}

function inspectLevelString(value) {
  if (typeof value !== "string" || value.length < 10) {
    return { available: false, encodedLength: value?.length ?? 0, decodedLength: 0 };
  }
  if (value.includes(";") && value.includes(",")) {
    return { available: true, encodedLength: value.length, decodedLength: value.length, encoding: "plain" };
  }
  try {
    let normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    normalized += "=".repeat((4 - normalized.length % 4) % 4);
    const bytes = Buffer.from(normalized, "base64");
    for (const [encoding, decode] of [["gzip", gunzipSync], ["zlib", inflateSync], ["raw-deflate", inflateRawSync]]) {
      try {
        const decoded = decode(bytes, { maxOutputLength: 64 * 1024 * 1024 }).toString("utf8");
        if (decoded.length > 10 && decoded.includes(";")) {
          return { available: true, encodedLength: value.length, decodedLength: decoded.length, encoding };
        }
      } catch {}
    }
  } catch {}
  return { available: false, encodedLength: value.length, decodedLength: 0, encoding: "unrecognized" };
}

async function probe(id) {
  // Matches utils.py in Cvolton/GDHistory-Downloader:
  // http://www.boomlings.com/database/{endpoint}.php
  // gameVersion=22, binaryVersion=38, gdw=0, public client secret,
  // and an explicitly empty User-Agent.
  const body = new URLSearchParams({
    levelID: id,
    gameVersion: "22",
    binaryVersion: "38",
    gdw: "0",
    secret: "Wmfd2893gb7"
  });
  const url = "http://www.boomlings.com/database/downloadGJLevel22.php";
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "User-Agent": "",
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body,
      redirect: "follow",
      signal: AbortSignal.timeout(30000)
    });
    const text = await response.text();
    const prefix = text.slice(0, 120).replace(/[^\x20-\x7E]/g, "?");
    const levelInfoText = text.split("#", 1)[0] ?? "";
    const levelInfo = levelInfoText ? parsePairs(levelInfoText) : {};
    const reportedId = levelInfo[1] == null ? null : String(levelInfo[1]);
    const levelString = inspectLevelString(levelInfo[4]);
    return {
      id,
      httpStatus: response.status,
      finalUrl: response.url,
      redirected: response.redirected,
      responseBytes: Buffer.byteLength(text),
      responsePrefix: prefix,
      responseMarker: text.startsWith("-1") ? "-1" : text.startsWith("1:") ? "level-record" : "other",
      reportedLevelId: reportedId,
      levelString
    };
  } catch (error) {
    return {
      id,
      error: String(error).slice(0, 240),
      cause: String(error?.cause?.code || error?.cause?.message || "").slice(0, 160)
    };
  }
}

console.log("Testing the exact public request format used by Cvolton/GDHistory-Downloader.");
console.log("This is read-only and makes no archive/database changes.");
console.log("IDs:", ids.join(", "));
const results = [];
for (let i = 0; i < ids.length; i++) {
  if (i > 0) await new Promise((resolve) => setTimeout(resolve, 5000));
  const result = await probe(ids[i]);
  results.push(result);
  console.log("RESULT " + JSON.stringify(result));
}
const successful = results.filter((result) => result.levelString?.available === true).length;
console.log("SUMMARY " + JSON.stringify({
  tested: results.length,
  playableDataReturned: successful,
  allResults: results
}));
