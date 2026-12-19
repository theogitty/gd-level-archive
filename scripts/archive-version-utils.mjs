// Helpers for safe, append-only Internet Archive level versioning.
import { createHash } from "node:crypto";
import { gunzipSync, inflateSync } from "node:zlib";

function xmlDecode(value) {
  return String(value || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

export function parseArchivedGdlvl(bytes) {
  const xml = gunzipSync(Buffer.from(bytes), { maxOutputLength: 64 * 1024 * 1024 }).toString("utf8");
  if (!xml.includes("<plist") || !xml.includes("</plist>")) {
    throw new Error("Archived .gdlvl is not a recognizable gzipped plist.");
  }
  const fields = {};
  const pairPattern = /<key>(k\d+)<\/key>\s*(?:<string>([\s\S]*?)<\/string>|<integer>([\s\S]*?)<\/integer>|<real>([\s\S]*?)<\/real>|<true\s*\/>|<false\s*\/>)/g;
  for (const match of xml.matchAll(pairPattern)) {
    const key = match[1];
    if (match[2] !== undefined) fields[key] = xmlDecode(match[2]);
    else if (match[3] !== undefined) fields[key] = String(match[3]);
    else if (match[4] !== undefined) fields[key] = String(match[4]);
    else fields[key] = xmlDecode(match[0]).includes("<true") ? "1" : "0";
  }
  if (!fields.k1 || !fields.k4 || !fields.k2) {
    throw new Error("Archived .gdlvl is missing its level ID, title or playable data.");
  }
  let playableData;
  try {
    playableData = inflateSync(Buffer.from(String(fields.k4).replace(/-/g, "+").replace(/_/g, "/"), "base64"));
  } catch {
    // Older backups may contain a base64url payload with omitted padding.
    let encoded = String(fields.k4).replace(/-/g, "+").replace(/_/g, "/");
    encoded += "=".repeat((4 - (encoded.length % 4)) % 4);
    playableData = inflateSync(Buffer.from(encoded, "base64"));
  }
  if (playableData.length < 20) throw new Error("Archived .gdlvl has an empty or invalid playable level payload.");
  return { fields, playableData };
}

export function archiveContentFingerprint(bytes) {
  const parsed = parseArchivedGdlvl(bytes);
  const fields = parsed.fields;
  // Deliberately omit mutable popularity metrics (downloads, likes and ratings).
  // Changes to the playable objects or meaningful level metadata create a new version.
  const stable = {
    id: fields.k1,
    title: fields.k2,
    description: fields.k3 || "",
    playableDataSha256: createHash("sha256").update(parsed.playableData).digest("hex"),
    creator: fields.k5 || "",
    playerId: fields.k6 || "",
    difficulty: fields.k7 || "",
    song: fields.k8 || "",
    levelVersion: fields.k16 || "",
    gameVersion: fields.k17 || "",
    length: fields.k23 || "",
    demon: fields.k25 || "",
    auto: fields.k33 || "",
    twoPlayer: fields.k43 || "",
    officialSong: fields.k45 || "",
    objects: fields.k48 || "",
    binaryVersion: fields.k50 || "",
    accountId: fields.k60 || "",
    coins: fields.k64 || "",
    verifiedCoins: fields.k65 || "",
    starsRequested: fields.k66 || "",
    epicValue: fields.k75 || "",
    demonType: fields.k76 || "",
    editorTime: fields.k80 || "",
    totalEditorTime: fields.k81 || "",
    songIds: fields.k104 || "",
    sfxIds: fields.k105 || "",
    timestamp: fields.k95 || ""
  };
  return createHash("sha256").update(JSON.stringify(stable)).digest("hex");
}

export function archiveFileVersion(filename, levelId) {
  const id = String(levelId);
  if (!/^\d{1,12}$/.test(id) || typeof filename !== "string") return null;
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = filename.match(new RegExp("(?:^|-)"+escapedId+"(?:-v([1-9][0-9]*))?\\.gdlvl$", "i"));
  if (!match) return null;
  return match[1] ? Number(match[1]) : 1;
}

export function listArchiveVersions(files, levelId) {
  return (Array.isArray(files) ? files : [])
    .filter((file) => file && typeof file.name === "string" && !file.name.startsWith(".~~") && archiveFileVersion(file.name, levelId) !== null)
    .map((file) => ({ ...file, version: archiveFileVersion(file.name, levelId) }))
    .sort((a, b) => a.version - b.version || Number(a.mtime || 0) - Number(b.mtime || 0) || a.name.localeCompare(b.name));
}

export function nextArchiveVersion(files, levelId) {
  const versions = listArchiveVersions(files, levelId);
  return versions.reduce((max, file) => Math.max(max, file.version), 0) + 1;
}

export function versionedArchiveFilename(title, levelId, version) {
  const safeTitle = String(title || "Geometry Dash level")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._ -]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 100) || "Geometry-Dash-Level";
  const suffix = version <= 1 ? "" : "-v" + Math.trunc(version);
  return safeTitle + "-" + String(levelId) + suffix + ".gdlvl";
}

export function describeArchiveLevel(level) {
  const meta = level && typeof level === "object" ? level : {};
  const lines = [
    "Geometry Dash level ID: " + String(meta.id || ""),
    "Creator: " + String(meta.author || "Unknown creator"),
    "Difficulty: " + String(meta.difficulty || "Unrated"),
    "Length: " + String(meta.length || "Unknown"),
    "Level version: " + String(meta.version || 1),
    "Game version: " + String(meta.gameVersion || "Unknown"),
    "Uploaded: " + String(meta.uploadDate || "Unknown date"),
    "",
    "Level description:",
    String(meta.description || "(No description provided)")
  ];
  return lines.join("\n").slice(0, 12000);
}
