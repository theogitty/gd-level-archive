import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const opening = html.indexOf("<script>");
const closing = html.indexOf("</script>", opening + 8);
if (opening < 0 || closing < 0) throw new Error("Could not locate the inline script in index.html.");

new Script(html.slice(opening + 8, closing), { filename: "index.html:inline-script.js" });
console.log("Validated inline JavaScript syntax in index.html.");
