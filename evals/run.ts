import { readFile, writeFile } from "node:fs/promises";
import { audit } from "../src/core/audit.js";
import { CHECKS } from "../src/core/checks/index.js";
import { scoreSite, type SiteScore, type Truth } from "./score.js";
import { SITES, type SiteName } from "./sites.js";

/**
 * Runs the checker on sites with known problems and compares.
 *   npm run evals             prints the result and updates evals/results/planted.json and .md
 *   npm run evals -- --check  fails if the numbers got worse than the saved ones
 */
const here = (file: string) => new URL(file, import.meta.url);
const scores: SiteScore[] = [];

for (const name of Object.keys(SITES) as SiteName[]) {
  const truth = JSON.parse(await readFile(here(`truth/${name}.json`), "utf8")) as Truth;
  const site = await SITES[name]();
  try {
    scores.push(scoreSite(truth, await audit(site.origin, { maxPages: 25, policy: { allowLoopback: true } }), site.origin));
  } finally {
    await site.close();
  }
}

const sum = (count: (score: SiteScore) => number) => scores.reduce((total, score) => total + count(score), 0);
const found = sum((score) => score.found.length);
const missed = sum((score) => score.missed.length);
const alarms = sum((score) => score.falseAlarms.length);
const planted = found + missed;
const exercised = new Set(scores.flatMap((score) => score.found.map(({ check }) => check)));
const scored = CHECKS.filter(({ weight }) => weight > 0);

const table = [
  "| Site | Planted | Found | Missed | False alarms | Seconds |",
  "| --- | ---: | ---: | ---: | ---: | ---: |",
  ...scores.map((score) => `| ${score.site} | ${score.found.length + score.missed.length} | ${score.found.length} | ${score.missed.length} | ${score.falseAlarms.length} | ${score.seconds.toFixed(1)} |`),
  `| **All** | **${planted}** | **${found}** | **${missed}** | **${alarms}** | **${sum(({ seconds }) => seconds).toFixed(1)}** |`,
].join("\n");
const list = (title: string, items: string[]) => `\n${title}\n\n${items.length === 0 ? "None." : items.map((item) => `- ${item}`).join("\n")}\n`;
const markdown = `${table}\n${list(
  "Missed:",
  scores.flatMap((score) => score.missed.map(({ problem, pages }) => `${score.site}${pages[0] ? ` ${pages.join(", ")}` : ""}: ${problem}`)),
)}${list(
  "False alarms:",
  scores.flatMap((score) => score.falseAlarms.map(({ check, title, page }) => `${score.site}: ${check}, "${title}"${page ? ` on ${page}` : ""}`)),
)}`;
console.log(markdown);
console.log(`Checks that caught at least one planted problem: ${exercised.size} of ${scored.length}. Not exercised here: ${scored.filter(({ id }) => !exercised.has(id)).map(({ id }) => id).join(", ") || "none"}.`);

const results = here("results/planted.json");
if (process.argv.includes("--check")) {
  const saved = JSON.parse(await readFile(results, "utf8")) as { found: number; missed: number; false_alarms: number };
  if (found < saved.found || planted !== saved.found + saved.missed || alarms > saved.false_alarms) {
    console.error(`\nWorse than the saved result, or out of date. Saved: ${saved.found} found, ${saved.missed} missed, ${saved.false_alarms} false alarms.`);
    process.exit(1);
  }
} else {
  await writeFile(results, `${JSON.stringify({ planted, found, missed, false_alarms: alarms, sites: scores.map(({ site, found: caught, missed: not, falseAlarms, score }) => ({ site, found: caught, missed: not, falseAlarms, score })) }, null, 2)}\n`);
  await writeFile(here("results/planted.md"), markdown);
}
