import assert from "node:assert/strict";
import {
  decideArchiveLimit,
  mayRedistributeNewgroundsAudio,
  parseNewgroundsReuploadAllowlist,
  parseNewgroundsSongPage,
  safeNewgroundsFilename,
  latestSongMetadataFile,
  nextSongMetadataVersion
} from "./newgrounds-song-utils.mjs";

const licensedPage = `
<meta property="og:title" content="Test Track &amp; Mix">
<meta property="og:audio:artist" content="Example Artist">
<a href="/audio/download/123456">Download this song</a>
<a rel="license" href="https://creativecommons.org/licenses/by/4.0/">Creative Commons Attribution 4.0</a>
`;
const parsed = parseNewgroundsSongPage(licensedPage, "123456");
assert.equal(parsed.title, "Test Track & Mix");
assert.equal(parsed.artist, "Example Artist");
assert.equal(parsed.downloadUrl, "https://www.newgrounds.com/audio/download/123456");
assert.equal(parsed.licenseCode, "by");
assert.equal(parsed.licenseAllowsRedistribution, true);
assert.equal(mayRedistributeNewgroundsAudio(parsed), true);

const restrictedLicense = parseNewgroundsSongPage(`
<a href="/audio/download/123456">Download this song</a>
<a href="https://creativecommons.org/licenses/by-nc/4.0/">CC BY-NC</a>
`, "123456");
assert.equal(restrictedLicense.licenseAllowsRedistribution, false);
assert.equal(mayRedistributeNewgroundsAudio(restrictedLicense), false);
assert.equal(mayRedistributeNewgroundsAudio(restrictedLicense, new Set(["123456"])), true);

const noDownload = parseNewgroundsSongPage(`
<meta property="og:title" content="No Download">
<a href="https://audio.ngfiles.com/hidden-file.mp3">play audio</a>
<a href="https://creativecommons.org/licenses/by/4.0/">CC BY</a>
`, "123456");
assert.equal(noDownload.hasOfficialDownload, false);
assert.equal(noDownload.downloadUrl, "");
assert.equal(mayRedistributeNewgroundsAudio(noDownload), false);
assert.equal(mayRedistributeNewgroundsAudio(noDownload, new Set(["123456"])), false);

const mismatchedDownload = parseNewgroundsSongPage(
  '<a href="/audio/download/999">Download this song</a>',
  "123456"
);
assert.equal(mismatchedDownload.hasOfficialDownload, false);

const allowlist = parseNewgroundsReuploadAllowlist("123456, 7654321, invalid, 0, 123456");
assert.deepEqual([...allowlist].sort(), ["123456", "7654321"]);
assert.equal(safeNewgroundsFilename("Tést / Track", "123456", "mp3"), "Test-Track-123456.mp3");
assert.throws(() => parseNewgroundsSongPage("<title>bad</title>", "../123"), /Invalid Newgrounds song ID/);


assert.deepEqual(decideArchiveLimit({ httpOk: true, overLimit: 0, rationingEngaged: 0 }), {
  verified: true, allowed: true, reason: null
});
assert.deepEqual(decideArchiveLimit({ httpOk: true, overLimit: 0, rationingEngaged: 1 }), {
  verified: true, allowed: false, reason: "rationing-engaged"
});
assert.deepEqual(decideArchiveLimit({ httpOk: true, overLimit: 1, rationingEngaged: 0 }), {
  verified: false, allowed: false, reason: "over-limit"
});
assert.deepEqual(decideArchiveLimit({ httpOk: false, overLimit: 0, rationingEngaged: 0 }), {
  verified: false, allowed: false, reason: "http-error"
});
assert.equal(decideArchiveLimit({ httpOk: true, overLimit: null }).allowed, false);

assert.deepEqual(latestSongMetadataFile([]), null);
assert.deepEqual(latestSongMetadataFile([
  { name: "song-metadata.json" },
  { name: "song-metadata-v2.json" },
  { name: "song-metadata-v4.json" }
]), { name: "song-metadata-v4.json", version: 4 });
assert.deepEqual(latestSongMetadataFile(["song-metadata.json"]), {
  name: "song-metadata.json", version: 1
});
assert.equal(nextSongMetadataVersion([]), 1);
assert.equal(nextSongMetadataVersion(["song-metadata.json", "song-metadata-v3.json"]), 4);

console.log("Newgrounds song parser, redistribution gate, and metadata-version tests passed.");
