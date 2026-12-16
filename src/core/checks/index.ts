import type { SiteFacts } from "../crawl.js";
import { CATEGORIES, SEVERITIES, type Finding, type Report } from "../report.js";
import { accessChecks, refusedNote } from "./access.js";
import { addressChecks } from "./addresses.js";
import { contentChecks } from "./content.js";
import { sharingChecks } from "./sharing.js";
import type { Check, FindingDraft, Outcome } from "./types.js";

export const CHECKS: readonly Check[] = [...accessChecks, ...addressChecks, ...contentChecks, ...sharingChecks];

/** With a blocker in place the rest barely matters, so the score can't look healthy. */
export const BLOCKER_CAP = 35;

const MAX_PAGES_LISTED = 25;

export function assess(site: SiteFacts): Pick<Report, "score" | "verdict" | "categories" | "findings" | "passed" | "not_checked" | "notes"> {
  const outcomes = CHECKS.map((check) => ({ check, outcome: check.run(site) }));

  const findings = outcomes
    .flatMap(({ check, outcome }) => draftsIn(outcome).map((draft) => ({ check, draft })))
    .sort((a, b) => SEVERITIES.indexOf(a.draft.severity) - SEVERITIES.indexOf(b.draft.severity) || b.check.weight - a.check.weight)
    .map(({ check, draft }, index): Finding => toFinding(check, draft, `F${index + 1}`));

  const readable = site.pages.length > 0;
  const blocked = findings.some(({ severity }) => severity === "blocker");
  const raw = readable ? scoreOf(outcomes) : null;
  const score = raw === null ? null : blocked ? Math.min(raw, BLOCKER_CAP) : raw;

  return {
    score,
    verdict: verdictFor(score, findings, site),
    categories: Object.entries(CATEGORIES).map(([id, label]) => {
      const mine = outcomes.filter(({ check }) => check.category === id && check.weight > 0);
      return {
        id,
        label,
        score: readable ? scoreOf(mine) : null,
        passed: mine.filter(({ outcome }) => outcome.kind === "pass").length,
        failed: mine.filter(({ outcome }) => outcome.kind === "fail").length,
      };
    }),
    findings,
    passed: outcomes.filter(({ check, outcome }) => outcome.kind === "pass" && check.weight > 0).map(({ check }) => ({ check: check.id, title: check.title })),
    not_checked: outcomes.flatMap(({ check, outcome }) => (outcome.kind === "skip" ? [{ check: check.id, title: check.title, reason: outcome.reason }] : [])),
    notes: [...(site.start.refusedByRobots ? [refusedNote(site)] : []), ...site.notes],
  };
}

const draftsIn = (outcome: Outcome): FindingDraft[] => (outcome.kind === "fail" ? outcome.findings : outcome.kind === "pass" ? (outcome.notes ?? []) : []);

/** Points earned over points available. Checks that couldn't run count for neither. */
function scoreOf(outcomes: { check: Check; outcome: Outcome }[]): number | null {
  let earned = 0;
  let available = 0;
  for (const { check, outcome } of outcomes) {
    if (outcome.kind === "skip") continue;
    available += check.weight;
    earned += check.weight * (outcome.kind === "fail" ? 1 - outcome.share : 1);
  }
  if (available === 0) return null;
  // Round down, so 100 means every check passed and nothing was rounded away.
  return Math.floor((earned / available) * 100 + 1e-9);
}

function toFinding(check: Check, draft: FindingDraft, id: string): Finding {
  return {
    id,
    check: check.id,
    category: check.category,
    severity: draft.severity,
    title: draft.title,
    pages: (draft.pages ?? []).slice(0, MAX_PAGES_LISTED),
    evidence: draft.evidence,
    why: draft.why,
    fix: draft.fix,
    ...(draft.learnMore && { learn_more: draft.learnMore }),
  };
}

function verdictFor(score: number | null, findings: Finding[], site: SiteFacts): string {
  const count = (severity: Finding["severity"]) => findings.filter((finding) => finding.severity === severity).length;
  if (score === null) return site.start.refusedByRobots ? "Not scored. robots.txt keeps this tool out, so no page was read." : "Not scored. The first page couldn't be read.";
  if (count("blocker") > 0) return "Something is keeping this site out of search or hiding its content. Fix that before anything else.";
  if (count("high") > 0) return "It can be found, but at least one serious problem is holding it back.";
  if (count("medium") > 0) return "The basics work. A few things are worth fixing.";
  if (count("low") > 0) return "In good shape. Only small things left.";
  return "Everything this tool checks is in order.";
}
