import type { Finding, Report } from "./report.js";

export interface ReportDiff {
  before: { url: string; score: number | null };
  after: { url: string; score: number | null };
  fixed: Finding[];
  remaining: { before: Finding; after: Finding }[];
  added: Finding[];
}

/** Matches findings by check, so renumbering or rewording between runs doesn't look like progress. */
export function diffReports(before: Report, after: Report): ReportDiff {
  const real = (report: Report) => report.findings.filter(({ severity }) => severity !== "info");
  const unmatched = [...real(after)];
  const fixed: Finding[] = [];
  const remaining: ReportDiff["remaining"] = [];
  const ran = new Set(after.not_checked.map(({ check }) => check));
  for (const finding of real(before)) {
    const index = unmatched.findIndex(({ check, title, severity }) => check === finding.check && (title === finding.title || severity === finding.severity));
    const [match] = index >= 0 ? unmatched.splice(index, 1) : [];
    if (match) remaining.push({ before: finding, after: match });
    // A check that no longer runs hasn't been passed, so it isn't counted as fixed.
    else if (!ran.has(finding.check)) fixed.push(finding);
  }
  return { before: { url: before.url, score: before.score }, after: { url: after.url, score: after.score }, fixed, remaining, added: unmatched };
}

export function diffMarkdown(diff: ReportDiff): string {
  const score = (value: number | null) => (value === null ? "not scored" : `${value}/100`);
  const rows = [
    ...diff.fixed.map((finding) => [finding.severity, finding.title, "fixed"]),
    ...diff.remaining.map(({ before, after }) => [after.severity, before.title, after.pages.length < before.pages.length ? `better, ${after.pages.length} of ${before.pages.length} pages left` : "still there"]),
    ...diff.added.map((finding) => [finding.severity, finding.title, "new"]),
  ];
  return [
    `Score: ${score(diff.before.score)} before, ${score(diff.after.score)} after`,
    `${diff.fixed.length} fixed, ${diff.remaining.length} left, ${diff.added.length} new`,
    "",
    "| Severity | Problem | Now |",
    "| --- | --- | --- |",
    ...rows.map((row) => `| ${row.map((cell) => cell.replace(/\|/g, "/")).join(" | ")} |`),
  ].join("\n");
}
