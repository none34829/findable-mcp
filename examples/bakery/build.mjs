import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { layout } from "./layout.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));

/** Each page is a JSON header, a line with ---, then HTML. Files without a header are copied as they are. */
export async function build(out = join(root, "dist")) {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await cp(join(root, "static"), out, { recursive: true });
  for (const file of await readdir(join(root, "pages"))) {
    const source = (await readFile(join(root, "pages", file), "utf8")).replace(/\r\n/g, "\n");
    const slug = file.replace(/\.html$/, "");
    const split = source.indexOf("\n---\n");
    const html = split === -1 ? source : layout({ slug, ...JSON.parse(source.slice(0, split)) }, source.slice(split + 5));
    await writeFile(join(out, file), html);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`Built ${await build()}`);
