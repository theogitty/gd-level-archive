import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

for (const filename of ["index.html", "mod-status.html"]) {
  const html = await readFile(new URL(`../${filename}`, import.meta.url), "utf8");
  const opening = html.indexOf("<script>");
  const closing = html.indexOf("</script>", opening + 8);
  if (opening < 0 || closing < 0) {
    throw new Error(`Could not locate the inline script in ${filename}.`);
  }

  new Script(html.slice(opening + 8, closing), {
    filename: `${filename}:inline-script.js`,
  });
  console.log(`Validated inline JavaScript syntax in ${filename}.`);
}
