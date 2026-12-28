// Separate, bounded Internet Archive uploader for Geometry Dash Newgrounds custom songs.
import { createHash } from "node:crypto";
import {
  decideArchiveLimit,
  mayRedistributeNewgroundsAudio,
  parseNewgroundsReuploadAllowlist,
  parseNewgroundsSongPage,
  safeNewgroundsFilename,
  latestSongMetadataFile,
  nextSongMetadataVersion
} from "./newgrounds-song-utils.mjs";

const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const access = process.env.IA_S3_ACCESS_KEY;
const secret = process.env.IA_S3_SECRET_KEY;
if (!base || !key || !access || !secret) {
  throw new Error("Missing required repository secrets: SUPABASE_URL, SUPABASE_SECRET_KEY, IA_S3_ACCESS_KEY, IA_S3_SECRET_KEY.");
}
const headers = {
  apikey: key,
  ...(key.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + key }),
  "content-type": "application/json"
};
const allowlist = parseNewgroundsReuploadAllowlist(process.env.NEWGROUNDS_REUPLOAD_ALLOWLIST || "");
const MAX_AUDIO_BYTES = 250 * 1024 * 1024;
const RETRY_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const USER_AGENT = "GD-Level-Archive/1.0 (+https://github.com/theogitty/gd-level-archive)";

async function rest(path, options = {}) {
  const target = path instanceof URL ? path.toString() : base.replace(/\/+$/, "") + "/rest/v1/" + path;
  const method = String(options.method || "GET").toUpperCase();
  const retries = method === "GET" ? 3 : 1;
  let lastError;
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const response = await fetch(target, {
        ...options,
        headers: { ...headers, ...(options.headers || {}) },
        signal: options.signal || AbortSignal.timeout(45_000)
      });
      const text = await response.text();
      if (!response.ok) {
        const error = new Error("Supabase REST " + response.status + ": " + text.slice(0, 300));
        if (method === "GET" && (response.status === 429 || response.status >= 500) && attempt < retries - 1) {
          lastError = error;
          await new Promise((resolve) => setTimeout(resolve, 1000 * (2 ** attempt)));
          continue;
        }
        throw error;
      }
      return text ? JSON.parse(text) : null;
    } catch (error) {
      lastError = error;
      if (method !== "GET" || attempt === retries - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * (2 ** attempt)));
    }
  }
  throw lastError || new Error("Supabase request failed.");
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function encodeArchiveMeta(value) {
  return "uri(" + encodeURIComponent(String(value || "")) + ")";
}

function archiveIdentifier(songId) {
  if (!/^\d{1,12}$/.test(String(songId)) || String(songId) === "0") {
    throw new Error("Invalid Newgrounds song ID.");
  }
  return "gd-newgrounds-song-" + songId;
}

async function getArchiveMetadata(identifier) {
  const response = await fetch("https://archive.org/metadata/" + encodeURIComponent(identifier), {
    headers: { accept: "application/json", "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(20_000)
  });
  if (response.status === 404) return { files: [], metadata: {} };
  if (!response.ok) throw new Error("Internet Archive metadata returned HTTP " + response.status + ".");
  const metadata = await response.json();
  if (metadata?.is_dark === true || Number(metadata?.is_dark) === 1) {
    throw new Error("Internet Archive item is dark or restricted; refusing to modify it.");
  }
  if (!metadata || typeof metadata !== "object" || !Array.isArray(metadata.files)) {
    if (metadata && typeof metadata === "object" && Object.keys(metadata).length === 0) return { files: [], metadata: {} };
    throw new Error("Internet Archive returned an unverifiable song item record.");
  }
  return { files: metadata.files, metadata: metadata.metadata || {} };
}

async function downloadArchiveObject(identifier, filename) {
  const response = await fetch(
    "https://archive.org/download/" + encodeURIComponent(identifier) + "/" + encodeURIComponent(filename),
    { headers: { accept: "application/octet-stream", "user-agent": USER_AGENT }, redirect: "follow", cache: "no-store", signal: AbortSignal.timeout(45_000) }
  );
  if (!response.ok) throw new Error("Could not verify Internet Archive object " + filename + " (HTTP " + response.status + ").");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error("Internet Archive returned an empty song archive object.");
  return bytes;
}

async function uploadArchiveObject(identifier, filename, content, contentType, metadata) {
  const uploadHeaders = {
    authorization: "LOW " + access + ":" + secret,
    "content-type": contentType,
    "x-amz-auto-make-bucket": "1",
    "x-archive-auto-make-bucket": "1",
    "x-archive-queue-derive": "0",
    "x-archive-meta-mediatype": metadata.mediatype,
    "x-archive-meta-title": encodeArchiveMeta(metadata.title),
    "x-archive-meta-description": encodeArchiveMeta(metadata.description),
    "x-archive-meta-creator": encodeArchiveMeta(metadata.artist || "Unknown artist"),
    "x-archive-meta-source": metadata.sourceUrl,
    "x-archive-meta-subject": "Geometry Dash; Newgrounds; Newgrounds audio; " + (metadata.artist || "Unknown artist"),
    "x-archive-meta-gdla-song-id": metadata.songId,
    "x-archive-meta-gdla-song-license": metadata.licenseCode || "permission-not-recorded",
    "x-archive-meta-gdla-song-permission-basis": metadata.permissionBasis || "not-recorded",
    ...(metadata.licenseUrl ? { "x-archive-meta-licenseurl": metadata.licenseUrl } : {})
  };
  let target = "https://s3.us.archive.org/" + encodeURIComponent(identifier) + "/" + encodeURIComponent(filename);
  let redirects = 0;
  let lastError;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    let response;
    try {
      response = await fetch(target, {
        method: "PUT",
        headers: uploadHeaders,
        body: content,
        redirect: "manual",
        signal: AbortSignal.timeout(90_000)
      });
    } catch (error) {
      lastError = new Error("Internet Archive upload request failed: " + String(error).slice(0, 200));
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * (2 ** attempt)));
        continue;
      }
      throw lastError;
    }
    if ([301, 302, 307, 308].includes(response.status) && response.headers.get("location")) {
      if (++redirects > 4) throw new Error("Internet Archive redirected the song upload too many times.");
      target = new URL(response.headers.get("location"), target).toString();
      attempt -= 1;
      continue;
    }
    const body = (await response.text()).trim();
    if (response.ok && !body.includes("<Error") && !body.includes("<Code>")) return;
    lastError = new Error("Internet Archive upload failed with HTTP " + response.status + ": " + body.slice(0, 300));
    if (!([408, 425, 429].includes(response.status) || response.status >= 500) || attempt === 3) throw lastError;
    await new Promise((resolve) => setTimeout(resolve, 1000 * (2 ** attempt)));
  }
  throw lastError || new Error("Internet Archive song upload failed after retries.");
}

async function uploadAndVerify(identifier, filename, content, contentType, metadata) {
  const expected = Buffer.from(content);
  const existing = (await getArchiveMetadata(identifier)).files.find((file) => file?.name === filename);
  if (existing) {
    const current = await downloadArchiveObject(identifier, filename);
    if (current.equals(expected)) {
      console.log("SONG_FILE_UNCHANGED " + identifier + "/" + filename);
      return;
    }
    throw new Error("A same-named Internet Archive file has different bytes; refusing to overwrite " + filename + ".");
  }
  await uploadArchiveObject(identifier, filename, expected, contentType, metadata);
  const archived = await downloadArchiveObject(identifier, filename);
  if (!archived.equals(expected)) {
    throw new Error("Internet Archive song bytes did not match the uploaded bytes for " + filename + ".");
  }
  console.log("Verified exact Internet Archive bytes for " + identifier + "/" + filename + ".");
}

function allowedDownloadHost(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  const host = url.hostname.toLowerCase();
  return host === "audio.ngfiles.com" || host.endsWith(".ngfiles.com") ||
    host === "uploads.ungrounded.net" || host.endsWith(".ungrounded.net") ||
    ((host === "www.newgrounds.com" || host === "newgrounds.com") && /^\/audio\/download\/\d{1,12}\/?$/.test(url.pathname));
}

function extensionForAudio(contentType, disposition) {
  const mime = String(contentType || "").split(";")[0].trim().toLowerCase();
  const types = new Map([
    ["audio/mpeg", "mp3"], ["audio/mp3", "mp3"], ["audio/ogg", "ogg"],
    ["application/ogg", "ogg"], ["audio/wav", "wav"], ["audio/x-wav", "wav"],
    ["audio/flac", "flac"], ["audio/aac", "aac"], ["audio/mp4", "m4a"],
    ["audio/x-m4a", "m4a"], ["audio/opus", "opus"]
  ]);
  if (types.has(mime)) return types.get(mime);
  if (mime !== "application/octet-stream" && mime !== "binary/octet-stream") {
    throw new Error("Newgrounds download did not return a recognized audio content type (" + (mime || "missing") + ").");
  }
  const match = String(disposition || "").match(/filename\*?=(?:UTF-8''|")?([^";]+)/i);
  const filename = match ? decodeURIComponent(match[1].replace(/"$/, "")) : "";
  const extension = (filename.match(/\.([a-z0-9]{2,5})$/i) || [])[1]?.toLowerCase() || "";
  if (["mp3", "ogg", "wav", "flac", "aac", "m4a", "opus"].includes(extension)) return extension;
  throw new Error("Newgrounds returned a generic binary response without a recognized audio filename.");
}

async function downloadOfficialSong(downloadUrl, songId) {
  const requested = new URL(downloadUrl);
  if (!["newgrounds.com", "www.newgrounds.com"].includes(requested.hostname) ||
      !/^\/audio\/download\/\d{1,12}\/?$/.test(requested.pathname) ||
      !requested.pathname.includes("/" + songId)) {
    throw new Error("Refusing a non-canonical Newgrounds download URL.");
  }
  const response = await fetch(requested, {
    headers: { accept: "audio/*, application/octet-stream", "user-agent": USER_AGENT },
    redirect: "follow",
    signal: AbortSignal.timeout(90_000)
  });
  if (!response.ok) throw new Error("Official Newgrounds song download returned HTTP " + response.status + ".");
  if (!allowedDownloadHost(response.url)) throw new Error("Newgrounds redirected the official download to an unrecognized host.");
  const contentType = response.headers.get("content-type") || "";
  if (/^(text\/html|application\/(json|xml))/i.test(contentType)) {
    throw new Error("Newgrounds download returned a web page instead of audio.");
  }
  const extension = extensionForAudio(contentType, response.headers.get("content-disposition"));
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > MAX_AUDIO_BYTES) throw new Error("Newgrounds audio exceeds the 250 MiB archive safety limit.");
  if (!response.body) throw new Error("Newgrounds download response did not contain a readable body.");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_AUDIO_BYTES) {
        await reader.cancel();
        throw new Error("Newgrounds audio exceeded the 250 MiB archive safety limit.");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  if (!size) throw new Error("Newgrounds returned an empty audio file.");
  return { bytes: Buffer.concat(chunks, size), extension, contentType: contentType.split(";")[0] || "application/octet-stream" };
}

async function loadPendingSongs() {
  const cutoff = Date.now() - RETRY_COOLDOWN_MS;
  const url = new URL("/rest/v1/newgrounds_songs", base);
  url.searchParams.set("select", "song_id,source_url,last_checked_at,title,artist");
  url.searchParams.set("status", "in.(pending,failed,permission_required)");
  url.searchParams.set("or", "(last_checked_at.is.null,last_checked_at.lte." + cutoff + ")");
  url.searchParams.set("order", "created_at.asc");
  url.searchParams.set("limit", "25");
  const rows = await rest(url);
  if (!Array.isArray(rows)) throw new Error("Newgrounds song queue response was not an array.");
  return rows;
}

async function loadSongLevelLinks(songIds) {
  const result = new Map(songIds.map((id) => [id, []]));
  for (let offset = 0; offset < songIds.length; offset += 100) {
    const batch = songIds.slice(offset, offset + 100);
    if (!batch.length) continue;
    const url = new URL("/rest/v1/level_newgrounds_songs", base);
    url.searchParams.set("select", "song_id,level_id");
    url.searchParams.set("song_id", "in.(" + batch.join(",") + ")");
    const rows = await rest(url);
    if (!Array.isArray(rows)) throw new Error("Newgrounds song association response was not an array.");
    for (const row of rows) {
      const key = String(row.song_id);
      if (result.has(key)) result.get(key).push(String(row.level_id));
    }
  }
  for (const ids of result.values()) ids.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return result;
}

async function updateSong(songId, values) {
  await rest("newgrounds_songs?song_id=eq." + encodeURIComponent(songId), {
    method: "PATCH",
    headers: { prefer: "return=minimal" },
    body: JSON.stringify({ ...values, updated_at: Date.now() })
  });
}

async function saveSongMetadata(identifier, metadataJson, song, existingFiles = []) {
  const body = Buffer.from(metadataJson, "utf8");
  const metadata = {
    songId: song.songId,
    title: song.title || ("Newgrounds audio " + song.songId),
    artist: song.artist || "Unknown artist",
    sourceUrl: song.sourceUrl,
    licenseCode: song.licenseCode,
    licenseUrl: song.licenseUrl,
    description: [
      "Newgrounds song ID: " + song.songId,
      "Artist: " + (song.artist || "Unknown artist"),
      "Original Newgrounds page: " + song.sourceUrl,
      song.licenseUrl ? "License: " + song.licenseUrl : "Redistribution permission: not recorded; audio is not mirrored."
    ].join("\n")
  };
  const latest = latestSongMetadataFile(existingFiles);
  if (latest) {
    const archived = await downloadArchiveObject(identifier, latest.name);
    if (archived.equals(body)) {
      console.log("SONG_METADATA_UNCHANGED " + identifier + "/" + latest.name);
      return latest.name;
    }
  }
  const version = latest ? nextSongMetadataVersion(existingFiles) : 1;
  const filename = "song-metadata-v" + version + ".json";
  await uploadAndVerify(identifier, filename, body, "application/json", {
    ...metadata,
    mediatype: song.audioArchived ? "audio" : "data"
  });
  return filename;
}

async function processSong(songRow, levelLinks) {
  const songId = String(songRow.song_id || "").trim();
  const identifier = archiveIdentifier(songId);
  const sourceUrl = "https://www.newgrounds.com/audio/listen/" + songId;
  let page;
  const pageResponse = await fetch(sourceUrl, {
    headers: { accept: "text/html", "user-agent": USER_AGENT },
    redirect: "follow",
    signal: AbortSignal.timeout(30_000)
  });
  if (pageResponse.status === 404 || pageResponse.status === 410) {
    await updateSong(songId, { status: "unavailable", last_checked_at: Date.now(), last_error: "The public Newgrounds audio page is no longer available." });
    console.log("SONG_UNAVAILABLE " + songId);
    return;
  }
  if (!pageResponse.ok) throw new Error("Newgrounds audio page returned HTTP " + pageResponse.status + ".");
  if (!["www.newgrounds.com", "newgrounds.com"].includes(new URL(pageResponse.url).hostname)) {
    throw new Error("Newgrounds audio page redirected to an unrecognized host.");
  }
  const html = await pageResponse.text();
  if (!/<(?:!doctype\s+html|html)\b/i.test(html)) throw new Error("Newgrounds did not return a recognizable HTML song page.");
  page = parseNewgroundsSongPage(html, songId);
  const permitted = mayRedistributeNewgroundsAudio(page, allowlist);
  const permissionBasis = page.licenseAllowsRedistribution
    ? "creative-commons"
    : allowlist.has(songId) && page.hasOfficialDownload
      ? "owner-allowlist"
      : "none";
  let audio = null;
  let audioFilename = null;
  let audioSha256 = null;
  if (permitted) {
    audio = await downloadOfficialSong(page.downloadUrl, songId);
    audioSha256 = sha256(audio.bytes);
    const baseFilename = safeNewgroundsFilename(page.title || ("Newgrounds-song-" + songId), songId, audio.extension);
    const dot = baseFilename.lastIndexOf(".");
    audioFilename = baseFilename.slice(0, dot) + "-" + audioSha256.slice(0, 12) + baseFilename.slice(dot);
  }

  const links = levelLinks.get(songId) || [];
  const permissionReason = !page.hasOfficialDownload
    ? "No official public Newgrounds download button was found; audio was not mirrored."
    : !permitted
      ? "No supported redistribution license or owner permission allowlist entry is recorded; audio was not mirrored."
      : "";
  const songMetadata = {
    schema: "gdla-newgrounds-song-v1",
    song_id: songId,
    title: page.title || songRow.title || ("Newgrounds audio " + songId),
    artist: page.artist || songRow.artist || "",
    source_url: sourceUrl,
    official_download_available: page.hasOfficialDownload,
    license: { code: page.licenseCode || null, url: page.licenseUrl || null, automatic_redistribution_allowed: page.licenseAllowsRedistribution, permission_basis: permissionBasis },
    audio_mirrored: Boolean(audio),
    audio_filename: audioFilename,
    permission_note: permissionReason || null,
    associated_geometry_dash_level_ids: links,
    checked_at: new Date().toISOString()
  };
  const fullTitle = page.title || songRow.title || ("Newgrounds audio " + songId);
  const archiveDescription = [
    "Newgrounds song ID: " + songId,
    "Artist: " + (page.artist || songRow.artist || "Unknown artist"),
    "Original page: " + sourceUrl,
    page.licenseUrl ? "License: " + page.licenseUrl : "Redistribution license: not recorded.",
    "Associated Geometry Dash level IDs: " + (links.join(", ") || "Not recorded"),
    permissionReason
  ].filter(Boolean).join("\n");
  const metadataForUpload = {
    songId,
    title: fullTitle,
    artist: page.artist || songRow.artist || "Unknown artist",
    sourceUrl,
    licenseCode: page.licenseCode,
    licenseUrl: page.licenseUrl,
    permissionBasis,
    description: archiveDescription,
    audioArchived: Boolean(audio)
  };

  const currentArchive = await getArchiveMetadata(identifier);
  if (audio) {
    const exists = currentArchive.files.some((file) => file?.name === audioFilename);
    if (!exists) {
      await uploadArchiveObject(identifier, audioFilename, audio.bytes, audio.contentType, {
        ...metadataForUpload,
        mediatype: "audio"
      });
      const archived = await downloadArchiveObject(identifier, audioFilename);
      if (!archived.equals(audio.bytes)) throw new Error("Internet Archive audio bytes did not match the Newgrounds download.");
      console.log("SONG_AUDIO_UPLOADED " + songId + " " + audioFilename + " sha256=" + audioSha256);
    } else {
      const archived = await downloadArchiveObject(identifier, audioFilename);
      if (!archived.equals(audio.bytes)) throw new Error("A same-named Internet Archive audio file had different bytes; refusing to overwrite it.");
      console.log("SONG_AUDIO_UNCHANGED " + songId);
    }
  }
  const metadataFilename = await saveSongMetadata(
    identifier, JSON.stringify(songMetadata, null, 2) + "\n", metadataForUpload, currentArchive.files
  );
  const archivedAt = Date.now();
  await updateSong(songId, {
    status: audio ? "uploaded" : "permission_required",
    title: fullTitle,
    artist: page.artist || songRow.artist || null,
    license_url: page.licenseUrl || null,
    license_code: page.licenseCode || null,
    archive_identifier: identifier,
    archive_url: "https://archive.org/details/" + identifier,
    audio_filename: audioFilename,
    metadata_filename: metadataFilename,
    audio_sha256: audioSha256,
    last_checked_at: archivedAt,
    last_error: permissionReason || null
  });
  console.log((audio ? "SONG_ARCHIVED " : "SONG_METADATA_ONLY ") + songId + " -> " + identifier);
}

async function checkArchiveLimit(songId) {
  const url = new URL("https://s3.us.archive.org/");
  url.searchParams.set("check_limit", "1");
  url.searchParams.set("accesskey", access);
  url.searchParams.set("bucket", archiveIdentifier(songId));
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  let payload;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
  const decision = decideArchiveLimit({
    httpOk: response.ok,
    overLimit: payload && Object.hasOwn(payload, "over_limit") ? payload.over_limit : null,
    rationingEngaged: payload?.detail?.rationing_engaged ?? null
  });
  console.log("INTERNET_ARCHIVE_LIMIT_CHECK " + JSON.stringify({
    httpStatus: response.status,
    overLimit: payload?.over_limit ?? null,
    rationingEngaged: payload?.detail?.rationing_engaged ?? null,
    verified: decision.verified,
    allowed: decision.allowed,
    reason: decision.reason
  }));
  return decision;
}
async function main() {
  const songs = await loadPendingSongs();
  if (!songs.length) {
    console.log("No eligible Newgrounds songs are waiting.");
    return;
  }
  const limitDecision = await checkArchiveLimit(songs[0].song_id);
  if (!limitDecision.allowed) {
    console.log("NEWGROUNDS_BATCH_PAUSED " + JSON.stringify({
      reason: "archive-org-limit",
      detail: limitDecision.reason,
      selectedCount: songs.length
    }));
    return;
  }
  const songIds = songs.map((row) => String(row.song_id));
  const links = await loadSongLevelLinks(songIds);
  let archived = 0;
  let metadataOnly = 0;
  let failed = 0;
  for (const row of songs) {
    const id = String(row.song_id);
    try {
      const before = Date.now();
      await processSong(row, links);
      const refreshed = await rest("newgrounds_songs?select=status&song_id=eq." + encodeURIComponent(id) + "&limit=1");
      if (refreshed?.[0]?.status === "uploaded") archived += 1;
      else metadataOnly += 1;
      // Do not burst the public Newgrounds endpoint or Archive.org S3.
      if (Date.now() - before < 500) await new Promise((resolve) => setTimeout(resolve, 500 - (Date.now() - before)));
    } catch (error) {
      failed += 1;
      const message = String(error?.message || error).slice(0, 800);
      try {
        await updateSong(id, { status: "failed", last_checked_at: Date.now(), last_error: message });
      } catch (updateError) {
        console.error("Could not record Newgrounds song failure for " + id + ": " + String(updateError).slice(0, 200));
      }
      console.error("Newgrounds song " + id + ": " + message);
    }
  }
  console.log("NEWGROUNDS_BATCH_RESULT " + JSON.stringify({
    selected: songs.length,
    audioArchived: archived,
    metadataOnly,
    failed
  }));
}

if (process.argv[1]?.endsWith("newgrounds-song-uploader.mjs")) {
  main().catch((error) => {
    console.error("Newgrounds song uploader failed:", error?.stack || error);
    process.exitCode = 1;
  });
}
