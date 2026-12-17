import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { audit } from "../src/core/audit.js";
import type { Report } from "../src/core/report.js";

/**
 * A second opinion. The planted sites were written by the same people as the
 * checks, so this compares with Google's Lighthouse on real pages, for the
 * questions both tools answer.
 *
 *   npm run evals:lighthouse     needs Chrome and a few minutes. Not part of CI,
 *                                because other people's sites change.
 */
const PAGES = [
  "https://example.com/",
  "https://news.ycombinator.com/",
  "https://danluu.com/",
  "https://www.paulgraham.com/",
  "https://www.berkshirehathaway.com/",
  "https://sqlite.org/",
  "https://curl.se/",
  "https://nginx.org/",
  "https://www.debian.org/",
  "https://www.gnu.org/",
  "https://www.kernel.org/",
  "https://www.apache.org/",
  "https://www.python.org/",
  "https://nodejs.org/en",
  "https://react.dev/",
  "https://vuejs.org/",
  "https://astro.build/",
  "https://lichess.org/",
  "https://www.openstreetmap.org/",
  "https://www.gov.uk/",
  "https://www.nasa.gov/",
  "https://www.w3.org/",
  "https://excalidraw.com/",
  "https://en.wikipedia.org/wiki/Bread",
];

interface Audit {
  score: number | null;
}

/** Lighthouse audit on the left, the finding that says the same thing on the right. */
const SAME_QUESTION: { question: string; lighthouse: string; ours: (report: Report) => "pass" | "fail" | null }[] = [
  { question: "Has a title", lighthouse: "document-title", ours: (report) => verdict(report, "title", /no title/) },
  { question: "Has a description", lighthouse: "meta-description", ours: (report) => verdict(report, "description") },
  { question: "Search engines may list it", lighthouse: "is-crawlable", ours: (report) => worst(verdict(report, "noindex"), verdict(report, "search-robots")) },
  { question: "Images have alt text", lighthouse: "image-alt", ours: (report) => verdict(report, "image-alt") },
  { question: "Says its language", lighthouse: "html-has-lang", ours: (report) => verdict(report, "language") },
  { question: "Canonical is valid", lighthouse: "canonical", ours: (report) => verdict(report, "canonical") },
];

function verdict(report: Report, check: string, title?: RegExp): "pass" | "fail" | null {
  if (report.findings.some((finding) => finding.check === check && finding.severity !== "info" && (!title || title.test(finding.title)))) return "fail";
  if (report.passed.some((item) => item.check === check)) return "pass";
  // The check failed for another reason than the one Lighthouse asks about.
  return report.findings.some((finding) => finding.check === check) ? "pass" : null;
}

const worst = (...verdicts: ("pass" | "fail" | null)[]) => (verdicts.includes("fail") ? "fail" : verdicts.includes("pass") ? "pass" : null);

const run = promisify(execFile);
const cache = new URL(".cache/", import.meta.url);

async function lighthouse(url: string): Promise<Record<string, Audit>> {
  const file = new URL(`${url.replace(/\W+/g, "-")}.json`, cache);
  const saved = await readFile(file, "utf8").catch(() => null);
  if (saved) return JSON.parse(saved) as Record<string, Audit>;
  const only = SAME_QUESTION.map(({ lighthouse: id }) => id).join(",");
  const { stdout } = await run("npx", ["--yes", "lighthouse@13", url, `--only-audits=${only}`, "--output=json", "--quiet", '--chrome-flags="--headless=new"'], { shell: true, maxBuffer: 64 * 1024 * 1024 }).catch(
    // On Windows it can fail to delete its temporary profile after printing a good report.
    (error: unknown) => error as { stdout: string },
  );
  const { audits, runtimeError } = JSON.parse(stdout) as { audits: Record<string, Audit>; runtimeError?: { message: string } };
  if (runtimeError) throw new Error(runtimeError.message);
  await writeFile(file, JSON.stringify(audits));
  return audits;
}

await mkdir(cache, { recursive: true });
const rows = new Map(SAME_QUESTION.map(({ question }) => [question, { bothPass: 0, bothFail: 0, onlyOurs: [] as string[], onlyTheirs: [] as string[], skipped: 0 }]));
const seconds: number[] = [];
const unread: string[] = [];

for (const url of PAGES) {
  const report = await audit(url, { mode: "page" });
  seconds.push(report.duration_ms / 1000);
  if (report.score === null) {
    unread.push(`${url} (${report.verdict})`);
    continue;
  }
  const audits = await lighthouse(url).catch((error: unknown) => {
    unread.push(`${url} (Lighthouse: ${error instanceof Error ? error.message.slice(0, 120) : "failed"})`);
    return null;
  });
  if (!audits) continue;
  for (const { question, lighthouse: id, ours } of SAME_QUESTION) {
    const row = rows.get(question);
    const score = audits[id]?.score ?? null;
    const mine = ours(report);
    if (!row) continue;
    if (score === null || mine === null) row.skipped += 1;
    else if ((score === 1) === (mine === "pass")) row[mine === "pass" ? "bothPass" : "bothFail"] += 1;
    else if (mine === "fail") row.onlyOurs.push(url);
    else row.onlyTheirs.push(url);
  }
  console.error(`${url} done`);
}

const all = [...rows.values()];
const agree = all.reduce((sum, row) => sum + row.bothPass + row.bothFail, 0);
const disagree = all.reduce((sum, row) => sum + row.onlyOurs.length + row.onlyTheirs.length, 0);
const sorted = [...seconds].sort((a, b) => a - b);
const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
const markdown = [
  "| Question | Both say fine | Both say it fails | Only Findable says it fails | Only Lighthouse says it fails | Not comparable |",
  "| --- | ---: | ---: | ---: | ---: | ---: |",
  ...[...rows].map(([question, row]) => `| ${question} | ${row.bothPass} | ${row.bothFail} | ${row.onlyOurs.length} | ${row.onlyTheirs.length} | ${row.skipped} |`),
  "",
  `${agree} of ${agree + disagree} answers agree, on ${PAGES.length - unread.length} pages. One page took Findable ${median.toFixed(1)} seconds (median, slowest ${(sorted.at(-1) ?? 0).toFixed(1)}).`,
  "",
  ...[...rows].flatMap(([question, row]) => [...row.onlyOurs.map((url) => `- ${question}: only Findable fails ${url}`), ...row.onlyTheirs.map((url) => `- ${question}: only Lighthouse fails ${url}`)]),
  ...unread.map((line) => `- Not compared: ${line}`),
].join("\n");
console.log(markdown);
await writeFile(new URL("results/lighthouse.md", import.meta.url), `${markdown}\n`);
