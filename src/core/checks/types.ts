import type { SiteFacts } from "../crawl.js";
import { quoteSite } from "../quote.js";
import type { Category, Evidence, Severity } from "../report.js";

export interface FindingDraft {
  severity: Severity;
  title: string;
  pages?: string[];
  evidence: Evidence[];
  why: string;
  fix: string;
  learnMore?: string;
}

export type Outcome =
  | { kind: "pass"; notes?: FindingDraft[] }
  | { kind: "skip"; reason: string }
  /** share: how much of the check failed, 0 to 1. One bad page in ten costs a tenth. */
  | { kind: "fail"; share: number; findings: FindingDraft[] };

export interface Check {
  id: string;
  category: Category;
  /** Points this check is worth. docs/scoring.md explains the numbers. */
  weight: number;
  /** Reads as a true sentence when the check passes. */
  title: string;
  run: (site: SiteFacts) => Outcome;
}

export const pass: Outcome = { kind: "pass" };
export const skip = (reason: string): Outcome => ({ kind: "skip", reason });
export const fail = (share: number, ...findings: FindingDraft[]): Outcome => ({ kind: "fail", share: Math.min(1, Math.max(0, share)), findings });

/** Evidence copied from the site. Always goes through quoteSite. */
export const quoted = (label: string, text: string, page?: string, max?: number): Evidence => ({
  label,
  value: quoteSite(text, max),
  from_site: true,
  ...(page && { page }),
});

/** Evidence this tool measured itself. */
export const measured = (label: string, value: string, page?: string): Evidence => ({ label, value, from_site: false, ...(page && { page }) });

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export const unread = (site: SiteFacts): Outcome | null => (site.pages.length === 0 ? skip("The first page couldn't be read.") : null);
