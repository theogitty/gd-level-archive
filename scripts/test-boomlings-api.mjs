import assert from "node:assert/strict";
import {
  parseBoomlingsUser, parseBoomlingsLevelPage, parseBoomlingsCommentPage,
  postBoomlings, fetchBoomlingsUser
} from "./boomlings-api.mjs";

const searchUser = parseBoomlingsUser(
  "1:foundmyball:2:15976456:13:66:17:50:6::9:2:10:11:11:15:14:6:15:0:16:5056324:3:571:8:0:4:31#999:0:10"
);
assert.equal(searchUser.username, "foundmyball");
assert.equal(searchUser.playerID, "15976456");
assert.equal(searchUser.accountID, "5056324");
assert.equal(parseBoomlingsUser("-1"), null);

const detailedUser = parseBoomlingsUser(
  "1:Rifct:2:81183402:13:132:17:1921:10:17:11:12:51:105:3:23843:52:1607:46:36431:4:502:8:66:18:0:19:0:50:0:20:Rifct:21:334:22:129:23:67:24:148:25:62:26:40:28:1:43:38:48:1:53:25:54:1:30:6481:16:8927557:31::44:Rifct:45:RifctGD:55:1,2:56:3:57:4:29:1"
);
assert.equal(detailedUser.username, "Rifct");
assert.equal(detailedUser.playerID, "81183402");
assert.equal(detailedUser.accountID, "8927557");
assert.equal(detailedUser.icon, "334");
assert.equal(detailedUser.ship, "129");
assert.equal(detailedUser.spider, "38");
assert.equal(detailedUser.swing, "25");
assert.equal(detailedUser.jetpack, "1");
assert.equal(detailedUser.commentHistory, "all");

const levelRaw =
  "1:10565740:2:Bloodbath:3:VGhhbmtz:5:3:6:4993756:8:10:9:50:10:44138442:12:0:13:21:14:2375318:15:3:17:1:18:10:31:0:35:467339:38:1:39:10:42:0:43:6:45:24746:62:1700000000#4993756:Riot:37415##4:0:10#hash";
const levelPage = parseBoomlingsLevelPage(levelRaw);
assert.equal(levelPage.rows.length, 1);
assert.equal(levelPage.rows[0].id, "10565740");
assert.equal(levelPage.rows[0].name, "Bloodbath");
assert.equal(levelPage.rows[0].likes, 2375318);
assert.equal(levelPage.rows[0].playerID, "4993756");
assert.equal(levelPage.rows[0].author, "Riot");
assert.equal(levelPage.rows[0].difficulty, "Extreme Demon");
assert.equal(levelPage.rows[0].customSong, "467339");
assert.equal(levelPage.rows[0].verifiedCoins, true);
assert.equal(levelPage.rows[0].gameVersion, "2.1");
assert.equal(levelPage.rows[0].uploadDate, new Date(1700000000 * 1000).toISOString());
assert.equal(levelPage.total, 4);
assert.equal(levelPage.hasMore, true);
const unratedPage = parseBoomlingsLevelPage(
  "1:123:2:Unrated test:5:1:6:123:8:0:9:50:10:0:13:22:14:0:15:0:17::18:0#123:Test:456##1:0:10#hash"
);
assert.equal(unratedPage.rows[0].difficulty, "Unrated");
const legacyVersionPage = parseBoomlingsLevelPage(
  "1:124:2:Legacy version:5:1:6:123:8:10:9:20:10:0:13:3:14:0:15:0:17::18:0#123:Test:456##1:0:10#hash"
);
assert.equal(legacyVersionPage.rows[0].gameVersion, "1.2");
const version17Page = parseBoomlingsLevelPage(
  "1:125:2:Legacy 1.7:5:1:6:123:8:10:9:20:10:0:13:10:14:0:15:0:17::18:0#123:Test:456##1:0:10#hash"
);
assert.equal(version17Page.rows[0].gameVersion, "1.7");
assert.equal(parseBoomlingsLevelPage("-1").rows.length, 0);

const historyPage = parseBoomlingsCommentPage(
  "2~R0QgRG9jcyBhcmUgZXBpYw==~1~59291804~3~3935672~4~303~10~43~9~5 months~6~17381271:1~DevExit~9~119~10~18~11~16~14~0~15~2~16~173831#2:0:10",
  false
);
assert.equal(historyPage.rows.length, 1);
assert.equal(historyPage.rows[0].content, "GD Docs are epic");
assert.equal(historyPage.rows[0].levelID, "59291804");
assert.equal(historyPage.rows[0].likes, 303);
assert.equal(historyPage.hasMore, true);

const accountComments = parseBoomlingsCommentPage(
  "2~NTAwMCBzdGFycyE=~4~9~9~2 months~6~1756926#67:0:10",
  true
);
assert.equal(accountComments.rows[0].content, "5000 stars!");
assert.equal(accountComments.rows[0].levelID, "");
assert.equal(accountComments.rows[0].commentID, "1756926");

let captured = null;
const fakeFetch = async (url, init) => {
  captured = { url, init };
  return new Response("1:Tester:2:123:16:456", { status: 200 });
};
const raw = await postBoomlings("getGJUsers20.php", { str: "Tester" }, { fetchImpl: fakeFetch });
assert.equal(raw, "1:Tester:2:123:16:456");
assert.match(captured.url, /getGJUsers20\.php$/);
assert.equal(captured.init.method, "POST");
assert.equal(captured.init.headers["user-agent"], "");
assert.equal(new URLSearchParams(captured.init.body).get("secret"), "Wmfd2893gb7");
assert.equal(new URLSearchParams(captured.init.body).get("str"), "Tester");

const userFetchCalls = [];
const userFetch = async (url, init) => {
  userFetchCalls.push({ url, init });
  if (url.endsWith("getGJUsers20.php")) return new Response("1:Tester:2:123:16:456", { status: 200 });
  return new Response("1:Tester:2:123:16:456:50:0:21:4", { status: 200 });
};
const resolved = await fetchBoomlingsUser("Tester", { fetchImpl: userFetch });
assert.equal(resolved.playerID, "123");
assert.equal(resolved.accountID, "456");
assert.equal(userFetchCalls.length, 2);
console.log("BOOMLINGS API TESTS PASSED");
