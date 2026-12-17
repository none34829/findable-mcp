import type { Report } from "../src/core/report.js";

export interface Planted {
  problem: string;
  /** The check that should catch it. null: no check looks for this. */
  check: string | null;
  pages: string[];
  /** Text the evidence has to contain, for telling two problems of one kind apart. */
  mentions?: string;
}

export interface Truth {
  site: string;
  about: string;
  planted: Planted[];
  traps?: string[];
}

export interface SiteScore {
  site: string;
  found: Planted[];
  missed: Planted[];
  /** Anything reported that wasn't planted: a whole finding, or a single page listed under a real one. */
  falseAlarms: { check: string; title: string; page: string | null }[];
  score: number | null;
  seconds: number;
}

/**
 * Strict on purpose. A problem counts as found only if the right check names
 * every affected page. One extra page under a correct finding is a false alarm.
 */
export function scoreSite(truth: Truth, report: Report, origin: string): SiteScore {
  const path = (url: string) => (url.startsWith(origin) ? url.slice(origin.length) || "/" : url);
  const findings = report.findings.filter(({ severity }) => severity !== "info").map((finding) => ({ ...finding, pages: finding.pages.map(path) }));
  const covers = (planted: Planted) =>
    findings
      .filter(({ check }) => check === planted.check)
      .some(
        (finding) =>
          planted.pages.every((page) => page === "*" || finding.pages.includes(page)) && (!planted.mentions || finding.evidence.some(({ value }) => value.includes(planted.mentions ?? ""))),
      );
  const expected = (check: string) => truth.planted.filter((planted) => planted.check === check);

  return {
    site: truth.site,
    found: truth.planted.filter(covers),
    missed: truth.planted.filter((planted) => !covers(planted)),
    falseAlarms: findings.flatMap(({ check, title, pages }): SiteScore["falseAlarms"] => {
      const known = expected(check);
      if (known.length === 0) return [{ check, title, page: null }];
      const allowed = known.flatMap((planted) => planted.pages);
      if (allowed.includes("*") || allowed.length === 0) return [];
      return pages.filter((page) => !allowed.includes(page)).map((page) => ({ check, title, page }));
    }),
    score: report.score,
    seconds: report.duration_ms / 1000,
  };
}
