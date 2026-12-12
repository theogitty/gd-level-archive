import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const inlineScripts = [...html.matchAll(/<script\\b[^>]*>([\\s\\S]*?)<\\/script>/gi)];
if (inlineScripts.length === 0) throw new Error("index.html has no inline scripts.");

for (let index = 0; index < inlineScripts.length; index++) {
  new Script(inlineScripts[index][1], { filename: `index.html:inline-script-${index + 1}.js` });
}

console.log(`Validated ${inlineScripts.length} inline script block(s) in index.html.`);
