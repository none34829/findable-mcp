import { assess } from "./checks/index.js";
import { crawl, type Progress } from "./crawl.js";
import { SafeFetcher, type Resolver } from "./net/fetcher.js";
import { HOSTED_POLICY, parseTarget, type NetworkPolicy } from "./net/policy.js";
import { quoteSite } from "./quote.js";
import type { Report } from "./report.js";
import { VERSION } from "./version.js";

export interface AuditOptions {
  mode?: "site" | "page";
  maxPages?: number;
  /** When time runs out, the pages read so far are still reported. */
  budgetMs?: number;
  policy?: NetworkPolicy;
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
  /** Tests use this to play the part of a hostile DNS server. */
  resolver?: Resolver;
}

export const PAGE_LIMITS = { default: 10, max: 25 } as const;

export async function audit(input: string, options: AuditOptions = {}): Promise<Report> {
  const started = performance.now();
  const checkedAt = new Date().toISOString();
  const mode = options.mode ?? "site";
  const policy = options.policy ?? HOSTED_POLICY;
  const target = parseTarget(input, policy);
  const fetcher = new SafeFetcher(policy, options.resolver);
  try {
    const site = await crawl(target, fetcher, {
      mode,
      maxPages: mode === "page" ? 1 : Math.min(PAGE_LIMITS.max, Math.max(1, options.maxPages ?? PAGE_LIMITS.default)),
      budgetMs: options.budgetMs ?? (mode === "page" ? 30_000 : 75_000),
      signal: options.signal,
      onProgress: options.onProgress,
    });
    return {
      version: VERSION,
      mode,
      requested_url: target.href,
      url: site.startUrl,
      checked_at: checkedAt,
      duration_ms: Math.round(performance.now() - started),
      ...assess(site),
      pages: site.pages.map(({ url, status, title, words }) => ({ url, status, title: title === null ? null : quoteSite(title), words })),
      skipped_by_robots: site.skippedByRobots.slice(0, 25),
    };
  } finally {
    fetcher.close();
  }
}
