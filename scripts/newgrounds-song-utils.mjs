// Conservative Newgrounds song-page parsing. Never extract hidden audio URLs.
const NG_ORIGIN = "https://www.newgrounds.com";
const ALLOWED_CC_CODES = new Set(["cc0", "by", "by-sa", "by-nd"]);

function decodeHtml(value) {
  return String(value || "")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function attribute(tag, name) {
  const escaped = name.replace(/[.*+?^$|(){}[\]\\]/g, "\\$&");
  const source = String(tag);
  const quoted = source.match(new RegExp("\\b" + escaped + "\\s*=\\s*(['\"])(.*?)\\1", "i"));
  if (quoted) return decodeHtml(quoted[2]);
  const unquoted = source.match(new RegExp("\\b" + escaped + "\\s*=\\s*([^\\s>]+)", "i"));
  return decodeHtml(unquoted ? unquoted[1] : "");
  return decodeHtml(match ? (match[1] ?? match[2] ?? match[3] ?? "") : "");
}

function plainText(value) {
  return decodeHtml(String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ")).trim();
}

function findMeta(html, names) {
  for (const tag of String(html).match(/<meta\b[^>]*>/gi) || []) {
    const key = (attribute(tag, "property") || attribute(tag, "name") || "").toLowerCase();
    if (names.includes(key)) {
      const content = attribute(tag, "content");
      if (content) return content.slice(0, 500);
    }
  }
  return "";
}

function parseLicenseUrl(html) {
  for (const tag of String(html).match(/<a\b[^>]*>/gi) || []) {
    const href = attribute(tag, "href");
    if (!href) continue;
    let url;
    try { url = new URL(href, NG_ORIGIN); } catch { continue; }
    if (url.hostname !== "creativecommons.org" && !url.hostname.endsWith(".creativecommons.org")) continue;
    const path = url.pathname.toLowerCase();
    if (/^\/publicdomain\/zero\/1\.0\/?$/.test(path)) {
      return { url: url.href, code: "cc0", allowed: true };
    }
    const match = path.match(/^\/licenses\/(by(?:-sa|-nd)?|by-nc(?:-sa|-nd)?)\/(2\.0|2\.5|3\.0|4\.0)\/?$/);
    if (!match) continue;
    const code = match[1];
    return { url: url.href, code, allowed: ALLOWED_CC_CODES.has(code) };
  }
  return { url: "", code: "", allowed: false };
}

function findOfficialDownload(html, songId) {
  const anchors = String(html).match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const anchor of anchors) {
    const href = attribute(anchor, "href");
    const text = plainText(anchor.replace(/^<a\b[^>]*>/i, "").replace(/<\/a>$/i, ""));
    if (!/download/i.test(text) || !/song/i.test(text)) continue;
    let url;
    try { url = new URL(href, NG_ORIGIN); } catch { continue; }
    if (!["newgrounds.com", "www.newgrounds.com"].includes(url.hostname)) continue;
    if (url.pathname !== "/audio/download/" + songId && url.pathname !== "/audio/download/" + songId + "/") continue;
    return url.href;
  }
  return "";
}

export function parseNewgroundsSongPage(html, songId) {
  const id = String(songId || "").trim();
  if (!/^\d{1,12}$/.test(id) || id === "0") throw new Error("Invalid Newgrounds song ID.");
  const sourceUrl = NG_ORIGIN + "/audio/listen/" + id;
  const title = findMeta(html, ["og:title", "twitter:title"]) ||
    plainText((String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
  const artist = findMeta(html, ["og:audio:artist", "music_author", "author"]);
  const license = parseLicenseUrl(html);
  const downloadUrl = findOfficialDownload(html, id);
  return {
    songId: id,
    sourceUrl,
    title: title.slice(0, 300),
    artist: artist.slice(0, 200),
    downloadUrl,
    hasOfficialDownload: Boolean(downloadUrl),
    licenseUrl: license.url,
    licenseCode: license.code,
    licenseAllowsRedistribution: license.allowed
  };
}

export function parseNewgroundsReuploadAllowlist(value) {
  return new Set(String(value || "").split(",").map((part) => part.trim()).filter((part) => /^\d{1,12}$/.test(part) && part !== "0"));
}

export function mayRedistributeNewgroundsAudio(song, allowlist = new Set()) {
  const id = String(song?.songId || "");
  return Boolean(song?.hasOfficialDownload) &&
    (ALLOWED_CC_CODES.has(String(song?.licenseCode || "").toLowerCase()) ||
      (allowlist instanceof Set && allowlist.has(id)));
}

export function safeNewgroundsFilename(title, songId, extension = "mp3") {
  const safeTitle = String(title || "Newgrounds-song")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._ -]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 90) || "Newgrounds-song";
  const safeExtension = String(extension || "mp3").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "mp3";
  return safeTitle + "-" + String(songId) + "." + safeExtension;
}


export function decideArchiveLimit(input = {}) {
  const overLimit = input.overLimit == null || input.overLimit === ""
    ? null
    : Number(input.overLimit);
  const rationingEngaged = input.rationingEngaged == null || input.rationingEngaged === ""
    ? null
    : Number(input.rationingEngaged);
  const hasValidOverLimit = overLimit !== null && Number.isFinite(overLimit);
  const verified = input.httpOk === true && hasValidOverLimit && overLimit === 0;
  let reason = null;
  if (input.httpOk !== true) reason = "http-error";
  else if (!hasValidOverLimit) reason = "invalid-limit-response";
  else if (overLimit !== 0) reason = "over-limit";
  else if (rationingEngaged !== null && (!Number.isFinite(rationingEngaged) || rationingEngaged > 0)) reason = "rationing-engaged";
  return {
    verified,
    allowed: verified && reason === null,
    reason
  };
}

export function latestSongMetadataFile(files = []) {
  const candidates = [];
  for (const file of files) {
    const name = typeof file === "string" ? file : file?.name;
    if (typeof name !== "string") continue;
    if (name === "song-metadata.json") candidates.push({ name, version: 1 });
    const match = name.match(/^song-metadata-v([1-9][0-9]*)\.json$/i);
    if (match) candidates.push({ name, version: Number(match[1]) });
  }
  candidates.sort((a, b) => a.version - b.version || a.name.localeCompare(b.name));
  return candidates.length ? candidates[candidates.length - 1] : null;
}

export function nextSongMetadataVersion(files = []) {
  const latest = latestSongMetadataFile(files);
  return latest ? latest.version + 1 : 1;
}
