import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

/**
 * Two build outputs:
 *   src/generated/card.ts                    the report card, one self-contained HTML string
 *   plugin/skills/findable/scripts/findable.mjs     the checker, one file that runs with plain Node
 *
 * Both are committed. The skill has to work for someone who only copied its
 * folder, and CI fails if either one is out of date.
 */
const check = process.argv.includes("--check");
const stale = [];

async function output(file, text) {
  const current = await readFile(file, "utf8").catch(() => "");
  if (current === text) return;
  if (check) stale.push(file);
  else await writeFile(file, text);
}

const script = await build({
  entryPoints: ["src/ui/card.tsx"],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2022",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  legalComments: "none",
  charset: "utf8",
  write: false,
});
const css = await build({ entryPoints: ["src/ui/card.css"], bundle: true, minify: true, charset: "utf8", write: false });
// "</script" inside the bundle would end the tag early.
const js = script.outputFiles[0].text.trim().replace(/<\/script/gi, "<\\/script");
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Findable report</title><style>${css.outputFiles[0].text.trim()}</style></head><body><div id="root"></div><script>${js}</script></body></html>`;
await output("src/generated/card.ts", `// Built by scripts/build.mjs from src/ui. Don't edit.\nexport const CARD_HTML = ${JSON.stringify(html)};\n`);

const cli = await build({
  entryPoints: ["src/cli.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  charset: "utf8",
  legalComments: "none",
  minify: true,
  metafile: true,
  // A few bundled packages still call require().
  banner: { js: 'import{createRequire as __createRequire}from"node:module";const require=__createRequire(import.meta.url);' },
  write: false,
});
if (process.argv.includes("--sizes")) {
  const sizes = Object.entries(Object.values(cli.metafile.outputs)[0].inputs).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput);
  for (const [file, { bytesInOutput }] of sizes.slice(0, 12)) console.log(Math.round(bytesInOutput / 1024), "kB", file);
}
await mkdir("plugin/skills/findable/scripts", { recursive: true });
await output("plugin/skills/findable/scripts/findable.mjs", cli.outputFiles[0].text);
if (!check) await chmod("plugin/skills/findable/scripts/findable.mjs", 0o755);

if (stale.length > 0) {
  console.error(`Out of date: ${stale.join(", ")}. Run npm run build and commit the result.`);
  process.exit(1);
}
console.log(`card ${Math.round(html.length / 1024)} kB, cli ${Math.round(cli.outputFiles[0].text.length / 1024)} kB${check ? ", both up to date" : ""}`);
