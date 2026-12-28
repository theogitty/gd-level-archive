// Content-aware Internet Archive uploader for public Geometry Dash player profiles.
import { createHash } from "node:crypto";
import {
  formatProfileArchiveText, nextProfileVersion, profileIconFilename, profileVersionFilename,
  validateProfileSnapshot, validatePublicProfileIdentity
} from "./profile-archive-utils.mjs";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const ACCESS = process.env.IA_S3_ACCESS_KEY;
const SECRET = process.env.IA_S3_SECRET_KEY;
if (!SUPABASE_URL || !SUPABASE_KEY || !ACCESS || !SECRET) {
  throw new Error("Missing SUPABASE_URL, SUPABASE_SECRET_KEY, IA_S3_ACCESS_KEY, IA_S3_SECRET_KEY.");
}
const BASE = SUPABASE_URL.replace(/\/+$/, "") + "/rest/v1/";
const HEADERS = {
  apikey: SUPABASE_KEY,
  ...(SUPABASE_KEY.startsWith("sb_secret_") ? {} : { authorization: "Bearer " + SUPABASE_KEY }),
  "content-type": "application/json"
};
const RETRY_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const MAX_VALID_PROFILES_PER_RUN = 25;
const PAGE_SIZE = 50;
const MAX_ROWS_INSPECTED_PER_RUN = 500;
const MIN_ROW_BUDGET_MS = 60 * 1000;
const RUN_DEADLINE = Date.now() + 24 * 60 * 1000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function sha256(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
function parseJson(value, fallback) {
  if (value && typeof value === "object") return value;
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return fallback;
}
async function rest(path, options = {}) {
  const response = await fetch(path instanceof URL ? path.toString() : BASE + path, {
    ...options,
    headers: { ...HEADERS, ...(options.headers || {}) },
    signal: options.signal || AbortSignal.timeout(45000)
  });
  const body = await response.text();
  if (!response.ok) throw new Error("Supabase REST HTTP " + response.status + ": " + body.slice(0, 300));
  if (!body) return [];
  try { return JSON.parse(body); } catch { throw new Error("Supabase returned invalid JSON."); }
}
function archiveIdentifier(playerID) {
  if (!/^[0-9]{1,12}$/.test(String(playerID)) || String(playerID) === "0") {
    throw new Error("Invalid Geometry Dash player ID.");
  }
  return "gd-profile-archive-" + playerID;
}
function encodeMeta(value) { return "uri(" + encodeURIComponent(String(value || "")) + ")"; }
async function getArchiveMetadata(identifier) {
  const response = await fetch("https://archive.org/metadata/" + encodeURIComponent(identifier), {
    headers: { accept: "application/json" }, signal: AbortSignal.timeout(20000)
  });
  if (response.status === 404) return { files: [], metadata: {} };
  if (!response.ok) throw new Error("Internet Archive metadata returned HTTP " + response.status + ".");
  const metadata = await response.json();
  if (metadata?.is_dark === true || Number(metadata?.is_dark) === 1) {
    throw new Error("Internet Archive profile item is dark/restricted; refusing to modify it.");
  }
  if ((Array.isArray(metadata) && metadata.length === 0) ||
      (metadata && typeof metadata === "object" && !Array.isArray(metadata) && Object.keys(metadata).length === 0)) {
    return { files: [], metadata: {} };
  }
  if (!metadata || typeof metadata !== "object" || !Array.isArray(metadata.files)) {
    throw new Error("Internet Archive returned an unverifiable profile file listing.");
  }
  return { files: metadata.files, metadata: metadata.metadata || {} };
}
async function downloadArchiveObject(identifier, filename) {
  const response = await fetch(
    "https://archive.org/download/" + encodeURIComponent(identifier) + "/" + encodeURIComponent(filename),
    { headers: { accept: "application/octet-stream" }, redirect: "follow", cache: "no-store",
      signal: AbortSignal.timeout(45000) }
  );
  if (!response.ok) throw new Error("Could not read archived object " + filename + " (HTTP " + response.status + ").");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error("Internet Archive returned an empty object for " + filename + ".");
  return bytes;
}
async function uploadArchiveObject(identifier, filename, content, mimeType, metadata) {
  const headers = {
    authorization: "LOW " + ACCESS + ":" + SECRET,
    "content-type": mimeType,
    "x-amz-auto-make-bucket": "1",
    "x-archive-auto-make-bucket": "1",
    "x-archive-queue-derive": "0",
    "x-archive-meta-mediatype": mimeType.startsWith("image/") ? "image" : "data",
    "x-archive-meta-title": encodeMeta(metadata.title),
    "x-archive-meta-description": encodeMeta(metadata.description),
    "x-archive-meta-creator": encodeMeta(metadata.username),
    "x-archive-meta-source": metadata.sourceUrl,
    "x-archive-meta-subject": "Geometry Dash; Geometry Dash player profile; public profile; " + metadata.username,
    "x-archive-meta-gdla-profile-id": String(metadata.playerID),
    "x-archive-meta-gdla-profile-account-id": String(metadata.accountID || ""),
    "x-archive-meta-gdla-profile-version": String(metadata.version),
    "x-archive-meta-gdla-content-sha256": String(metadata.contentHash)
  };
  let target = "https://s3.us.archive.org/" + encodeURIComponent(identifier) + "/" + encodeURIComponent(filename);
  let redirects = 0, lastError;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    let response;
    try {
      response = await fetch(target, {
        method: "PUT", headers, body: content, redirect: "manual", signal: AbortSignal.timeout(90000)
      });
    } catch (error) {
      lastError = new Error("Internet Archive profile upload request failed: " + String(error).slice(0, 220));
      if (attempt < 3) { await pause(1000 * (2 ** attempt)); continue; }
      throw lastError;
    }
    if ([301, 302, 307, 308].includes(response.status) && response.headers.get("location")) {
      if (++redirects > 4) throw new Error("Internet Archive redirected the profile upload too many times.");
      target = new URL(response.headers.get("location"), target).toString();
      attempt -= 1;
      continue;
    }
    const body = (await response.text()).trim();
    if (response.ok && !body.includes("<Error") && !body.includes("<Code>")) return;
    lastError = new Error("Internet Archive profile upload returned HTTP " + response.status + ": " + body.slice(0, 300));
    if (!([408, 425, 429].includes(response.status) || response.status >= 500) || attempt === 3) throw lastError;
    await pause(1000 * (2 ** attempt));
  }
  throw lastError || new Error("Internet Archive profile upload failed.");
}
async function uploadAndVerify(identifier, filename, bytes, mimeType, metadata, existingFiles) {
  const expected = Buffer.from(bytes);
  if (existingFiles.has(filename)) {
    const current = await downloadArchiveObject(identifier, filename);
    if (!current.equals(expected)) {
      throw new Error("A same-named Internet Archive profile file has different bytes; refusing to overwrite " + filename + ".");
    }
    console.log("PROFILE_FILE_UNCHANGED " + identifier + "/" + filename);
    return;
  }
  await uploadArchiveObject(identifier, filename, expected, mimeType, metadata);
  const archived = await downloadArchiveObject(identifier, filename);
  if (!archived.equals(expected)) throw new Error("Archived bytes did not match the upload for " + filename + ".");
  existingFiles.add(filename);
  console.log("PROFILE_FILE_VERIFIED " + identifier + "/" + filename);
}
function profileJsonFiles(files, playerID) {
  const prefix = "profile-" + playerID + "-v";
  return (files || []).filter((file) => typeof file?.name === "string" &&
    file.name.startsWith(prefix) && /^[1-9][0-9]*\.json$/i.test(file.name.slice(prefix.length)))
    .sort((a, b) => Number(a.name.slice(prefix.length).replace(/\.json$/i, "")) -
      Number(b.name.slice(prefix.length).replace(/\.json$/i, "")));
}
function currentVersionFile(files, playerID) {
  const versioned = profileJsonFiles(files, playerID);
  if (versioned.length) {
    const latest = versioned[versioned.length - 1];
    return { file: latest, version: Number(latest.name.match(/-v([1-9][0-9]*)\.json$/i)?.[1] || 1) };
  }
  const legacy = (files || []).find((file) => file?.name === "profile-" + playerID + ".json" || file?.name === "profile.json");
  return legacy ? { file: legacy, version: 1 } : null;
}
async function loadPendingProfiles(afterPlayerID, limit) {
  const cutoff = Date.now() - RETRY_COOLDOWN_MS;
  const url = new URL("/rest/v1/profiles", BASE);
  url.searchParams.set("select", "player_id,account_id,username,status,profile_json,icons_json,submitted_at,last_checked_at");
  url.searchParams.set("status", "in.(pending,failed)");
  url.searchParams.set("or", "(last_checked_at.is.null,last_checked_at.lte." + cutoff + ")");
  url.searchParams.set("order", "player_id.asc");
  if (afterPlayerID) url.searchParams.set("player_id", "gt." + afterPlayerID);
  url.searchParams.set("limit", String(limit));
  const rows = await rest(url);
  if (!Array.isArray(rows)) throw new Error("Supabase profile queue was not an array.");
  return rows;
}
async function updateProfile(playerID, values) {
  await rest("profiles?player_id=eq." + encodeURIComponent(playerID), {
    method: "PATCH", headers: { prefer: "return=minimal" },
    body: JSON.stringify({ ...values, updated_at: Date.now() })
  });
}
function buildSnapshot(row) {
  const snapshot = parseJson(row.profile_json, {});
  const icons = parseJson(row.icons_json, []);
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new Error("Profile snapshot JSON is missing or invalid.");
  }
  if (!Array.isArray(icons)) throw new Error("Profile icon collection is invalid.");
  const manifest = icons.map((icon) => ({
    form: String(icon.form || "icon"),
    filename: String(icon.fileName || icon.filename || ""),
    mimeType: String(icon.mimeType || "image/png"),
    size: Number(icon.size || 0),
    sha256: String(icon.sha256 || "")
  }));
  return { snapshot: { ...snapshot, iconManifest: manifest }, icons };
}
async function fetchCurrentPublicProfile(playerID) {
  const response = await fetch("https://gdbrowser.com/api/profile/" + encodeURIComponent(playerID) + "?player=1", {
    headers: { accept: "application/json", "user-agent": "GD-Level-Archive/1.0" },
    signal: AbortSignal.timeout(25000)
  });
  const body = await response.text();
  if (response.status === 404 || body.trim() === "-1") {
    return { valid: false, reason: "The public profile no longer exists." };
  }
  if (!response.ok) {
    throw new Error("GDBrowser profile validation returned HTTP " + response.status + ": " + body.slice(0, 180));
  }
  let profile;
  try { profile = JSON.parse(body); }
  catch { throw new Error("GDBrowser profile validation returned invalid JSON."); }
  if (profile === -1 || profile === "-1" || profile?.error) {
    return { valid: false, reason: "GDBrowser reports that this public profile does not exist." };
  }
  const identity = validatePublicProfileIdentity(playerID, profile);
  if (!identity.valid) return { valid: false, reason: "The public profile failed identity validation: " + identity.reason };
  return { valid: true, profile, username: identity.username };
}
async function uploadProfile(row) {
  const playerID = String(row.player_id);
  const accountID = String(row.account_id || "");
  const username = String(row.username || "Unknown player");
  const identifier = archiveIdentifier(playerID);
  const { snapshot, icons } = buildSnapshot(row);
  const jsonBytes = Buffer.from(JSON.stringify(snapshot, null, 2) + "\n", "utf8");
  const contentHash = sha256(jsonBytes);
  const archive = await getArchiveMetadata(identifier);
  const existingFiles = new Set(archive.files.map((file) => String(file?.name || "")).filter(Boolean));
  const existingVersion = currentVersionFile(archive.files, playerID);
  let version;
  if (existingVersion) {
    const previous = await downloadArchiveObject(identifier, existingVersion.file.name);
    if (previous.equals(jsonBytes)) {
      version = existingVersion.version;
      console.log("PROFILE_SNAPSHOT_UNCHANGED " + playerID + " version=" + version);
    } else {
      version = nextProfileVersion(archive.files, playerID);
    }
  } else {
    version = nextProfileVersion(archive.files, playerID);
  }
  const title = "Geometry Dash profile: " + username + " (Player ID " + playerID + ")";
  const sourceUrl = "https://gdbrowser.com/u/" + encodeURIComponent(username);
  const description = [
    "Public Geometry Dash profile backup for " + username + ".",
    "Player ID: " + playerID,
    "Account ID: " + (accountID || "not supplied"),
    "Includes public profile fields, " + (snapshot.commentHistory?.length || 0) + " player comments, " +
      (snapshot.profilePosts?.length || 0) + " public profile-wall comments, and " + icons.length + " separate icon image(s).",
    "Profile description: " + String(snapshot.profile?.description || snapshot.profile?.bio || "").slice(0, 300)
  ].join("\n");
  const metadata = { title, description, username, playerID, accountID, sourceUrl, version, contentHash };
  const textSnapshot = {
    ...snapshot,
    iconManifest: icons.map((icon) => ({
      form: String(icon.form || "icon"),
      filename: profileIconFilename(playerID, version, String(icon.form || "icon"), String(icon.extension || "png")),
      mimeType: String(icon.mimeType || "image/png"),
      size: Number(icon.size || 0),
      sha256: String(icon.sha256 || "")
    }))
  };
  const textBytes = Buffer.from(formatProfileArchiveText(textSnapshot), "utf8");
  const jsonFilename = profileVersionFilename(playerID, version, "json");
  const textFilename = profileVersionFilename(playerID, version, "txt");
  // Upload image files first and the JSON manifest last. An interrupted attempt
  // is safely resumable because same-name objects must match byte-for-byte.
  for (const icon of icons) {
    const encoded = String(icon.contentBase64 || "");
    if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
      throw new Error("A profile icon has invalid base64 data (" + String(icon.form || "unknown") + ").");
    }
    const bytes = Buffer.from(encoded, "base64");
    if (!bytes.length || (icon.sha256 && sha256(bytes) !== String(icon.sha256))) {
      throw new Error("Profile icon integrity check failed for " + String(icon.form || "unknown") + ".");
    }
    const form = String(icon.form || "icon");
    const extension = String(icon.extension || "png").toLowerCase();
    const filename = profileIconFilename(playerID, version, form, extension);
    await uploadAndVerify(identifier, filename, bytes, String(icon.mimeType || "image/png"), metadata, existingFiles);
    await pause(100);
  }
  await uploadAndVerify(identifier, textFilename, textBytes, "text/plain; charset=utf-8", metadata, existingFiles);
  await uploadAndVerify(identifier, jsonFilename, jsonBytes, "application/json", metadata, existingFiles);
  await updateProfile(playerID, {
    status: "uploaded",
    archive_identifier: identifier,
    archive_url: "https://archive.org/details/" + identifier,
    archived_at: Date.now(),
    last_checked_at: Date.now(),
    last_error: null,
    profile_hash: contentHash
  });
  console.log("PROFILE_ARCHIVED " + playerID + " " + username + " version=" + version +
    " icons=" + icons.length + " comments=" + (snapshot.commentHistory?.length || 0));
}
async function checkArchiveLimit(identifier) {
  const url = new URL("https://s3.us.archive.org/");
  url.searchParams.set("check_limit", "1");
  url.searchParams.set("accesskey", ACCESS);
  url.searchParams.set("bucket", identifier);
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15000) });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch {}
  const verified = response.ok && payload && Object.hasOwn(payload, "over_limit") &&
    Number(payload.over_limit) === 0 && !(Number(payload?.detail?.rationing_engaged) > 0);
  return { allowed: Boolean(verified), verified: Boolean(verified), status: response.status,
    overLimit: payload?.over_limit ?? null, rationing: payload?.detail?.rationing_engaged ?? null };
}
async function main() {
  const firstRows = await loadPendingProfiles("", 1);
  if (!firstRows.length) {
    console.log("No public profiles are waiting for Internet Archive upload.");
    return;
  }
  const firstIdentifier = archiveIdentifier(firstRows[0].player_id);
  const limit = await checkArchiveLimit(firstIdentifier);
  console.log("PROFILE_ARCHIVE_LIMIT " + JSON.stringify(limit));
  if (!limit.allowed) {
    console.log("Profile batch paused: Internet Archive upload limit/rationing could not be verified as available.");
    return;
  }

  let uploaded = 0, failed = 0, skippedInvalid = 0, deferred = 0;
  let validProfilesAttempted = 0, rowsInspected = 0, afterPlayerID = "";
  let stopScanning = false;
  while (validProfilesAttempted < MAX_VALID_PROFILES_PER_RUN &&
      rowsInspected < MAX_ROWS_INSPECTED_PER_RUN && Date.now() + MIN_ROW_BUDGET_MS < RUN_DEADLINE &&
      !stopScanning) {
    const pageLimit = Math.min(PAGE_SIZE, MAX_ROWS_INSPECTED_PER_RUN - rowsInspected);
    const rows = await loadPendingProfiles(afterPlayerID, pageLimit);
    if (!rows.length) break;
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      rowsInspected += 1;
      afterPlayerID = String(row.player_id);
      if (Date.now() + MIN_ROW_BUDGET_MS > RUN_DEADLINE) {
        deferred += rows.length - index;
        stopScanning = true;
        break;
      }
      const playerID = String(row.player_id);
      let profileValidated = false;
      try {
        const snapshot = parseJson(row.profile_json, {});
        const storedIdentity = validateProfileSnapshot(playerID, snapshot);
        if (!storedIdentity.valid) {
          skippedInvalid += 1;
          await updateProfile(playerID, {
            status: "invalid", last_checked_at: Date.now(),
            last_error: "Invalid stored profile snapshot; not uploaded: " + storedIdentity.reason
          });
          console.warn("PROFILE_SKIPPED_INVALID " + playerID + ": " + storedIdentity.reason);
          continue;
        }
        const current = await fetchCurrentPublicProfile(playerID);
        if (!current.valid) {
          skippedInvalid += 1;
          await updateProfile(playerID, {
            status: "invalid", last_checked_at: Date.now(), last_error: current.reason
          });
          console.warn("PROFILE_SKIPPED_NONEXISTENT " + playerID + ": " + current.reason);
          continue;
        }
        // Only a valid, currently-existing profile consumes the per-run upload quota.
        profileValidated = true;
        validProfilesAttempted += 1;
        row.username = current.username;
        row.account_id = String(current.profile.accountID ?? current.profile.accountId ?? row.account_id ?? "");
        row.profile_json = {
          ...snapshot, playerID, username: current.username,
          accountID: row.account_id, profile: current.profile
        };
        await uploadProfile(row);
        uploaded += 1;
      } catch (error) {
        failed += 1;
        const message = String(error?.message || error).slice(0, 900);
        try {
          await updateProfile(playerID, { status: "failed", last_checked_at: Date.now(), last_error: message });
        } catch (updateError) {
          console.error("Could not record profile failure " + playerID + ": " + String(updateError).slice(0, 200));
        }
        console.error("Profile " + playerID + ": " + message);
        // A failed live profile lookup is an upstream outage, not proof the
        // profile is invalid. Stop this batch rather than wasting requests.
        if (!profileValidated) stopScanning = true;
      }
      await pause(500);
      if (validProfilesAttempted >= MAX_VALID_PROFILES_PER_RUN || stopScanning) break;
    }
  }
  console.log("PROFILE_UPLOADER_RESULT " + JSON.stringify({
    validProfilesAttempted, uploaded, failed,
    skippedInvalidOrNonexistent: skippedInvalid, rowsInspected, deferred
  }));
}
await main();
