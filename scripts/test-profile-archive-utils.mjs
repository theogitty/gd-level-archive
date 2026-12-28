import assert from "node:assert/strict";
import {
  extractCommentRows, formatProfileArchiveText, nextProfileVersion,
  normalizeCommentRecord, profileIconFilename, profileVersionFilename,
  validateProfileSnapshot, validatePublicProfileIdentity
} from "./profile-archive-utils.mjs";
const rows = extractCommentRows({ comments: [{ id: 2 }, null, { id: 3 }] });
assert.deepEqual(rows.map((row) => row.id), [2, 3]);
assert.equal(extractCommentRows([{ id: 1 }]).length, 1);
assert.deepEqual(extractCommentRows({ error: "private" }), []);
const comment = normalizeCommentRecord({ id: 12, levelId: 456, comment: "A public comment", likes: 3 });
assert.equal(comment.levelID, "456");
assert.equal(comment.levelURL, "https://gdbrowser.com/456");
assert.equal(comment.commentID, "12");
assert.equal(comment.content, "A public comment");
assert.equal(nextProfileVersion([], "123"), 1);
assert.equal(nextProfileVersion(["profile-123-v1.json", "profile-123-v4.json", "other.json"], "123"), 5);
assert.equal(nextProfileVersion(["profile-123.json"], "123"), 2);
assert.equal(profileVersionFilename("123", 2, "txt"), "profile-123-v2.txt");
assert.equal(profileIconFilename("123", 2, "wave", "png"), "profile-123-v2-icon-wave.png");
const report = formatProfileArchiveText({
  playerID: "123", accountID: "456", username: "Example",
  profile: { username: "Example", description: "Test profile", stars: 9 },
  commentHistoryVisibility: "all", commentHistoryStatus: "complete",
  commentHistory: [{ levelID: "789", levelURL: "https://gdbrowser.com/789", content: "GG" }],
  profilePostsStatus: "complete", profilePosts: [{ username: "Other", content: "Nice profile" }],
  iconManifest: [{ form: "cube", filename: "cube.png", mimeType: "image/png", sha256: "abc" }]
});
assert.match(report, /Player ID: 123/);
assert.match(report, /Account ID: 456/);
assert.match(report, /Test profile/);
assert.match(report, /Level ID: 789/);
assert.match(report, /Nice profile/);
assert.match(report, /cube\.png/);
assert.deepEqual(validatePublicProfileIdentity("123", { playerID: "123", username: "ValidPlayer" }), {
  valid: true, playerID: "123", username: "ValidPlayer"
});
assert.equal(validatePublicProfileIdentity("123", null).valid, false);
assert.equal(validatePublicProfileIdentity("123", { playerID: "124", username: "Other" }).reason, "player-id-mismatch");
assert.equal(validatePublicProfileIdentity("123", { playerID: "123" }).reason, "profile-username-missing");
assert.equal(validatePublicProfileIdentity("123", { playerID: "123", username: "Player 123" }).valid, false);
assert.equal(validateProfileSnapshot("123", {
  playerID: "123", username: "ValidPlayer", profile: { playerID: "123", username: "ValidPlayer" }
}).valid, true);
assert.equal(validateProfileSnapshot("123", { playerID: "123", profile: { playerID: "123" } }).valid, false);

console.log("PROFILE ARCHIVE UTILITY TESTS PASSED");
