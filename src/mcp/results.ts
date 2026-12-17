import type { CallToolResult } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { toCheckError, type CheckError } from "../core/errors.js";
import { evidenceSchema, SEVERITIES, type Finding, type Report } from "../core/report.js";
import type { Job } from "./jobs.js";
import { compare, comparisonText, findingText, fullText, runningText, summaryText } from "./text.js";

/** The card reads the whole job from here. Hosts keep _meta away from the model, so it costs no context. */
export const JOB_META_KEY = "findable/job";

const briefFinding = z.object({
  id: z.string(),
  category: z.string().describe("Which of the categories it counts against"),
  severity: z.enum(SEVERITIES),
  title: z.string(),
  page_count: z.number().int(),
  pages: z.array(z.string()).describe("One example page in a summary, all affected pages in full detail"),
  evidence: z.array(evidenceSchema).describe("The strongest piece of evidence in a summary, everything in full detail"),
  why: z.string().optional(),
  fix: z.string(),
  learn_more: z.string().optional(),
});

const siteResult = z.object({
  url: z.string(),
  score: z.number().int().nullable().describe("0 to 100 on Findable's own rubric, not a Google number. Null when the site couldn't be read."),
  verdict: z.string(),
  categories: z.array(z.object({ id: z.string(), label: z.string(), score: z.number().int().nullable() })),
  pages_read: z.number().int(),
  duration_ms: z.number(),
  findings: z.array(briefFinding),
  checks_passed: z.number().int(),
  not_checked: z.array(z.object({ title: z.string(), reason: z.string() })),
  notes: z.array(z.string()),
});

const briefProblem = z.object({ finding: z.string().describe("Its ID in that site's own report"), check: z.string(), title: z.string(), severity: z.string() });
const comparedSite = z.object({ url: z.string(), score: z.number().int().nullable(), report_id: z.string().describe("Opens this site's full report with get_report") });

export const resultSchema = z.object({
  status: z.enum(["done", "running", "cancelled"]).describe("running means: call get_report with report_id in a few seconds"),
  report_id: z.string(),
  progress: z.object({ done: z.number(), total: z.number(), message: z.string() }).optional(),
  report: siteResult.optional(),
  comparison: z
    .object({
      a: comparedSite,
      b: comparedSite,
      only_a_has: z.array(briefProblem),
      only_b_has: z.array(briefProblem),
      both_have: z.array(z.object({ check: z.string(), title: z.string() })),
    })
    .optional(),
});

export type ToolResult = z.infer<typeof resultSchema>;

export interface ResultOptions {
  detail: "summary" | "full";
  finding?: string | undefined;
}

export function jobResult(job: Job, options: ResultOptions): CallToolResult {
  const meta = { [JOB_META_KEY]: job };
  if (job.status === "running") return respond(runningText(job), { status: "running", report_id: job.id, progress: job.progress }, meta);
  if (job.status === "cancelled") {
    return respond(`The check of ${job.targets.join(" and ")} was cancelled. Nothing more will be fetched. Run it again to get a report.`, { status: "cancelled", report_id: job.id }, meta);
  }
  if (job.status === "failed" || !job.result) {
    return { ...errorText(job.error?.code ?? "internal", job.error?.message ?? "The check failed.", job.error?.next_step ?? "Try again."), _meta: meta };
  }
  if (job.result.kind === "comparison") {
    const { a, b } = job.result;
    if (options.finding) return errorText("report_not_found", "A comparison has no findings of its own.", `Ask for the finding in one site's report: ${job.id}.a for ${a.url}, or ${job.id}.b for ${b.url}.`);
    const { only_a, only_b, both } = compare(a, b);
    return respond(
      comparisonText(a, b, job.id),
      { status: "done", report_id: job.id, comparison: { a: { url: a.url, score: a.score, report_id: `${job.id}.a` }, b: { url: b.url, score: b.score, report_id: `${job.id}.b` }, only_a_has: only_a, only_b_has: only_b, both_have: both } },
      meta,
    );
  }

  const { report } = job.result;
  if (options.finding) {
    const wanted = report.findings.find(({ id }) => id.toLowerCase() === options.finding?.trim().toLowerCase());
    if (!wanted) {
      const known = report.findings.map(({ id }) => id).join(", ");
      return errorText("report_not_found", `This report has no finding called ${options.finding.slice(0, 20)}.`, known ? `It has: ${known}.` : "It has no findings at all.");
    }
    return respond(findingText(wanted), { status: "done", report_id: job.id, report: shape(report, [wanted], true) }, meta);
  }
  const full = options.detail === "full";
  const text = full ? fullText(report, job.id) : summaryText(report, job.id);
  return respond(text, { status: "done", report_id: job.id, report: shape(report, report.findings, full) }, meta);
}

function shape(report: Report, findings: Finding[], full: boolean): NonNullable<ToolResult["report"]> {
  return {
    url: report.url,
    score: report.score,
    verdict: report.verdict,
    categories: report.categories.map(({ id, label, score }) => ({ id, label, score })),
    pages_read: report.pages.length,
    duration_ms: report.duration_ms,
    findings: findings.map(({ id, category, severity, title, pages, evidence, why, fix, learn_more }) => ({
      id,
      category,
      severity,
      title,
      page_count: pages.length,
      pages: full ? pages : pages.slice(0, 1),
      evidence: full ? evidence : evidence.slice(0, 1),
      fix,
      ...(full && { why, ...(learn_more && { learn_more }) }),
    })),
    checks_passed: report.passed.length,
    not_checked: report.not_checked.map(({ title, reason }) => ({ title, reason })),
    notes: report.notes,
  };
}

const respond = (text: string, structuredContent: ToolResult, _meta: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text }], structuredContent, _meta });

export function errorResult(error: unknown): CallToolResult {
  const problem: CheckError = toCheckError(error);
  if (problem.code === "internal") console.error("findable: unexpected failure", error);
  return errorText(problem.code, problem.message, problem.nextStep);
}

const errorText = (code: string, message: string, nextStep: string): CallToolResult => ({
  content: [{ type: "text", text: `${message}\nWhat to try: ${nextStep}\n(error: ${code})` }],
  isError: true,
});
