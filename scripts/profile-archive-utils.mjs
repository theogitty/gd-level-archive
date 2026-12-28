// Public-profile snapshot formatting and version helpers for the GD Level Archive.
export function extractCommentRows(payload) {
  if (Array.isArray(payload)) return payload.filter((row) => row && typeof row === "object");
  for (const key of ["comments", "data", "results", "items"]) {
    if (Array.isArray(payload?.[key])) return payload[key].filter((row) => row && typeof row === "object");
  }
  return [];
}
export function normalizeCommentRecord(row) {
  const comment = { ...row };
  const levelID = String(row.levelID ?? row.levelId ?? row.level_id ?? row.level ?? "").trim();
  if (/^[0-9]{1,12}$/.test(levelID)) {
    comment.levelID = levelID;
    comment.levelURL = "https://gdbrowser.com/" + levelID;
  }
  const id = row.commentID ?? row.commentId ?? row.id ?? row.comment_id;
  if (id !== undefined && id !== null) comment.commentID = String(id);
  const content = row.content ?? row.comment ?? row.message ?? row.text;
  if (content !== undefined && content !== null) comment.content = String(content);
  return comment;
}
export function nextProfileVersion(files, playerID) {
  const pattern = new RegExp("^profile-" + String(playerID) + "-v([1-9][0-9]*)\\.json$", "i");
  let highest = 0;
  for (const file of files || []) {
    const name = typeof file === "string" ? file : file?.name;
    if (typeof name !== "string") continue;
    const match = name.match(pattern);
    if (match) highest = Math.max(highest, Number(match[1]));
    if (name.toLowerCase() === "profile-" + playerID + ".json" ||
        name.toLowerCase() === "profile.json") highest = Math.max(highest, 1);
  }
  return highest + 1;
}
export function profileVersionFilename(playerID, version, extension) {
  if (!/^[0-9]{1,12}$/.test(String(playerID))) throw new Error("Invalid Geometry Dash player ID.");
  if (!Number.isSafeInteger(Number(version)) || Number(version) < 1) throw new Error("Invalid profile version.");
  const ext = String(extension || "").replace(/^\./, "").toLowerCase();
  if (!["json", "txt"].includes(ext)) throw new Error("Unsupported profile archive extension.");
  return "profile-" + playerID + "-v" + Number(version) + "." + ext;
}
export function profileIconFilename(playerID, version, form, extension = "png") {
  if (!/^[0-9]{1,12}$/.test(String(playerID))) throw new Error("Invalid Geometry Dash player ID.");
  const safeForm = String(form || "").toLowerCase();
  if (!/^[a-z0-9-]{1,24}$/.test(safeForm)) throw new Error("Invalid icon form.");
  const ext = String(extension || "png").toLowerCase();
  if (!["png", "jpg", "jpeg", "webp"].includes(ext)) throw new Error("Unsupported icon image type.");
  return "profile-" + playerID + "-v" + Number(version) + "-icon-" + safeForm + "." + ext;
}
function printable(value) {
  if (value === null || value === undefined || value === "") return "(not supplied)";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}
function commentText(comment) {
  return String(comment?.content ?? comment?.comment ?? comment?.message ?? comment?.text ?? "");
}
export function formatProfileArchiveText(snapshot) {
  const profile = snapshot?.profile && typeof snapshot.profile === "object" ? snapshot.profile : {};
  const playerID = String(snapshot?.playerID ?? profile.playerID ?? profile.playerId ?? "");
  const accountID = String(snapshot?.accountID ?? profile.accountID ?? profile.accountId ?? "");
  const username = String(snapshot?.username ?? profile.username ?? profile.name ?? "Unknown player");
  const history = Array.isArray(snapshot?.commentHistory) ? snapshot.commentHistory : [];
  const wall = Array.isArray(snapshot?.profilePosts) ? snapshot.profilePosts : [];
  const icons = Array.isArray(snapshot?.iconManifest) ? snapshot.iconManifest : [];
  const description = profile.description ?? profile.bio ?? profile.userDescription ?? profile.userDesc ?? "";
  const lines = [
    "GEOMETRY DASH PUBLIC PROFILE ARCHIVE", "=====================================", "",
    "Username: " + username, "Player ID: " + playerID,
    "Account ID: " + (accountID || "(not supplied by the public profile endpoint)"),
    "Profile page: https://gdbrowser.com/u/" + encodeURIComponent(username),
    "Profile API source: " + String(snapshot?.profileSource || "https://gdbrowser.com/api/profile/" + playerID + "?player=1"),
    "", "PROFILE DESCRIPTION", "-------------------", printable(description),
    "", "PUBLIC PROFILE FIELDS", "---------------------",
    "The complete public profile response is reproduced below as JSON.",
    JSON.stringify(profile, null, 2), "", "PLAYER COMMENT HISTORY", "----------------------",
    "Visibility: " + String(snapshot?.commentHistoryVisibility || "unknown"),
    "Retrieval status: " + String(snapshot?.commentHistoryStatus || "not recorded"),
    "Comments archived: " + history.length
  ];
  for (let index = 0; index < history.length; index += 1) {
    const comment = history[index] || {};
    const levelID = String(comment.levelID || "");
    lines.push("", "[" + (index + 1) + "] " + (comment.date || comment.timestamp || comment.createdAt || "Date not supplied"),
      "Level ID: " + (levelID || "(not supplied)"),
      "Level URL: " + (comment.levelURL || (levelID ? "https://gdbrowser.com/" + levelID : "(not supplied)")),
      "Likes: " + String(comment.likes ?? comment.likeCount ?? "not supplied"),
      "Comment: " + commentText(comment), "Complete source record:", JSON.stringify(comment, null, 2));
  }
  lines.push("", "PUBLIC COMMENTS ON THIS PROFILE", "-------------------------------",
    "Retrieval status: " + String(snapshot?.profilePostsStatus || "not recorded"),
    "Profile comments archived: " + wall.length);
  for (let index = 0; index < wall.length; index += 1) {
    const comment = wall[index] || {};
    lines.push("", "[" + (index + 1) + "] " + (comment.date || comment.timestamp || comment.createdAt || "Date not supplied"),
      "Author: " + String(comment.username || comment.author || comment.name || "Unknown"),
      "Comment: " + commentText(comment), "Complete source record:", JSON.stringify(comment, null, 2));
  }
  lines.push("", "SEPARATE ICON IMAGE FILES IN THIS ITEM", "--------------------------------------",
    icons.length ? "" : "(No icon images were returned by the public icon endpoint.)");
  for (const icon of icons) {
    lines.push(String(icon.form || "icon") + ": " + String(icon.filename || "filename unavailable") +
      " · " + String(icon.mimeType || "image type unavailable") +
      " · SHA-256 " + String(icon.sha256 || "not supplied"));
  }
  lines.push("", "ICON RETRIEVAL NOTES", "--------------------",
    "Unavailable or unsupported icon forms reported by the public endpoint: " +
      printable(snapshot?.iconFetchErrors || []),
    "", "ARCHIVE SCOPE AND SOURCE NOTES", "------------------------------",
    "This item contains information returned by unauthenticated public Geometry Dash/GDBrowser endpoints at capture time.",
    "Player comment history was requested only when the public profile reported its visibility as 'all'.",
    "Friends-only, disabled, unavailable, or non-public information was not accessed.",
    "Private messages, credentials, private friend lists, and authenticated account data are not included.",
    "", "FULL SNAPSHOT JSON", "------------------",
    "See the matching profile-<playerID>-vN.json file for the complete structured source snapshot.", "");
  return lines.join("\n");
}

export function validatePublicProfileIdentity(playerID, profile) {
  const expectedID = String(playerID || "").trim();
  if (!/^[0-9]{1,12}$/.test(expectedID) || expectedID === "0") {
    return { valid: false, reason: "invalid-player-id" };
  }
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
    return { valid: false, reason: "profile-data-missing" };
  }
  const reportedID = String(profile.playerID ?? profile.playerId ?? profile.id ?? "").trim();
  if (reportedID !== expectedID) {
    return { valid: false, reason: "player-id-mismatch" };
  }
  const username = String(profile.username ?? profile.name ?? "").trim();
  if (!username || /^player\s+[0-9]+$/i.test(username)) {
    return { valid: false, reason: "profile-username-missing" };
  }
  return { valid: true, playerID: expectedID, username };
}

export function validateProfileSnapshot(playerID, snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return { valid: false, reason: "profile-snapshot-missing" };
  }
  if (String(snapshot.playerID ?? "").trim() !== String(playerID)) {
    return { valid: false, reason: "snapshot-player-id-mismatch" };
  }
  const identity = validatePublicProfileIdentity(playerID, snapshot.profile);
  if (!identity.valid) return identity;
  const snapshotUsername = String(snapshot.username ?? "").trim();
  if (snapshotUsername && snapshotUsername !== identity.username) {
    return { valid: false, reason: "snapshot-username-mismatch" };
  }
  return identity;
}
