import assert from "node:assert/strict";
import { deflateSync, gzipSync } from "node:zlib";
import {
  archiveContentFingerprint,
  archiveFileVersion,
  describeArchiveLevel,
  listArchiveVersions,
  nextArchiveVersion,
  parseArchivedGdlvl,
  versionedArchiveFilename
} from "./archive-version-utils.mjs";

function xmlEscape(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function makeGdlvl({ id = "128", title = "Test level", description = "A description", creator = "Creator", levelData = "1,1,2,2;3,3,4,4;5,5,6,6;7,7,8,8;", likes = "10" } = {}) {
  const data = deflateSync(Buffer.from(levelData, "utf8")).toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
  const descriptionBase64 = Buffer.from(description, "utf8").toString("base64");
  const entries = [
    ["k1", id, "string"], ["k2", title, "string"], ["k3", descriptionBase64, "string"],
    ["k4", data, "string"], ["k5", creator, "string"], ["k7", "3", "integer"],
    ["k11", "999", "integer"], ["k16", "1", "integer"], ["k17", "22", "integer"],
    ["k22", likes, "integer"], ["k23", "3", "integer"], ["k50", "51", "integer"]
  ];
  const body = entries.map(([key, value, type]) =>
    "<key>" + key + "</key>" + (type === "integer" ? "<integer>" + value + "</integer>" : "<string>" + xmlEscape(value) + "</string>")
  ).join("");
  return gzipSync(Buffer.from('<?xml version="1.0"?><plist version="1.0"><dict>' + body + "</dict></plist>", "utf8"));
}

const original = makeGdlvl();
const sameButPopularityChanged = makeGdlvl({ likes: "99" });
const changedPlayableData = makeGdlvl({ levelData: "1,1,9,9;3,3,4,4;5,5,6,6;7,7,8,8;" });
const changedDescription = makeGdlvl({ description: "Updated level description" });

const fingerprint = archiveContentFingerprint(original);
assert.equal(archiveContentFingerprint(sameButPopularityChanged), fingerprint, "popularity metrics must not create versions");
assert.notEqual(archiveContentFingerprint(changedPlayableData), fingerprint, "changed playable data must create a version");
assert.notEqual(archiveContentFingerprint(changedDescription), fingerprint, "changed level description must create a version");
assert.equal(parseArchivedGdlvl(original).fields.k1, "128");

const files = [
  { name: "Test-level-128.gdlvl", mtime: "100" },
  { name: "Test-level-128-v2.gdlvl", mtime: "200" },
  { name: "Not-this-level-1280.gdlvl", mtime: "300" },
  { name: "Test-level-128.txt", mtime: "400" }
];
assert.equal(archiveFileVersion("Test-level-128.gdlvl", "128"), 1);
assert.equal(archiveFileVersion("Test-level-128-v2.gdlvl", "128"), 2);
assert.equal(archiveFileVersion("Not-this-level-1280.gdlvl", "128"), null);
assert.deepEqual(listArchiveVersions(files, "128").map((file) => file.version), [1, 2]);
assert.equal(nextArchiveVersion(files, "128"), 3);
assert.equal(versionedArchiveFilename("Updated level", "128", 3), "Updated-level-128-v3.gdlvl");
assert.match(describeArchiveLevel({ id: "128", name: "Test", description: "Readable description" }), /Readable description/);

console.log("ARCHIVE VERSION UTILITY TESTS PASSED");
