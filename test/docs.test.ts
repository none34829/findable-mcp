import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHECKS } from "../src/core/checks/index.js";
import { PAGE_LIMITS } from "../src/core/crawl.js";
import { AI_CRAWLERS } from "../src/core/robots.js";
import { VERSION } from "../src/core/version.js";
import { LIMITS } from "../src/mcp/limits.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const readme = read("README.md");

describe("the docs match the code", () => {
  it("keeps README proof links usable outside GitHub", () => {
    const targets = [...readme.matchAll(/\]\(([^)]+)\)/g)].map(([, target]) => target ?? "");
    expect(targets).toContain("https://findable-mcp.vercel.app/#add");
    expect(read("public/index.html")).toContain('id="add"');
    expect(targets).toContain("https://findable-mcp.vercel.app/#missed-noindex");
    expect(read("public/index.html")).toContain('id="missed-noindex"');
    const project = "https://github.com/none34829/findable-mcp";
    const home = read("public/index.html");
    // GitHub excludes directory views from some crawlers. Send readers to the actual reports.
    expect(targets).toContain(`${project}/blob/main/examples/README.md`);
    for (const report of ["planted", "lighthouse"]) {
      const url = `${project}/blob/main/evals/results/${report}.md`;
      expect(targets).toContain(url);
      expect(home).toContain(`href="${url}"`);
    }
    expect(home).not.toContain(`${project}/tree/`);
    for (const target of targets) {
      expect(target).toMatch(/^https:\/\//);
      expect(target.startsWith(`${project}/tree/`)).toBe(false);
      const files = `${project}/blob/main/`;
      if (!target.startsWith(files)) continue;
      expect(statSync(new URL(`../${target.slice(files.length)}`, import.meta.url)).isFile()).toBe(true);
    }
  });

  it("lists every check with its points", () => {
    const rows = [...read("docs/checks.md").matchAll(/^\| `([\w-]+)` \|.*\| (\d+) \|$/gm)].map(([, id, points]) => [id, Number(points)]);
    expect(rows).toEqual(CHECKS.map(({ id, weight }) => [id, weight]));
  });

  it("names every AI crawler", () => {
    const checks = read("docs/checks.md");
    for (const { token } of AI_CRAWLERS) expect(checks).toContain(token);
  });

  it("states the real limits", () => {
    expect(readme).toContain(`pages (${PAGE_LIMITS.max})`);
    expect(readme).toContain(`up to ${LIMITS.everyone.count} checks a day`);
  });

  it("repeats the recorded eval numbers everywhere it gives them", () => {
    const total = /\*\*All\*\* \| \*\*(\d+)\*\* \| \*\*(\d+)\*\* \| \*\*(\d+)\*\* \| \*\*(\d+)\*\*/.exec(read("evals/results/planted.md"));
    const [, planted, found, , falseAlarms] = total ?? [];
    const agreed = /^(\d+ of \d+) answers agree/m.exec(read("evals/results/lighthouse.md"))?.[1];
    expect(agreed).toBeDefined();
    for (const text of [readme, read("public/index.html")]) {
      expect(text).toContain(`${found} of ${planted}`);
      expect(text).toContain(agreed);
    }
    expect(readme).toContain(`| False alarms | 3 | ${falseAlarms} |`);
  });

  it("has one version number", () => {
    for (const path of ["package.json", "plugin/.claude-plugin/plugin.json"]) expect((JSON.parse(read(path)) as { version: string }).version).toBe(VERSION);
  });

  it("uses no em dashes", () => {
    for (const path of ["README.md", "docs/checks.md", "docs/scoring.md", "docs/skill-run.md", "evals/README.md", "examples/README.md", "plugin/skills/findable/SKILL.md", "public/index.html", "public/privacy.html"]) {
      expect(read(path), path).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
