import { randomBytes } from "node:crypto";
import { CheckError, cancelled } from "./errors.js";
import { decodeText, type FetchedResource, type FetchOptions, type Redirect, type SafeFetcher } from "./net/fetcher.js";
import { isLoopbackHost } from "./net/policy.js";
import { readPage, type PageFacts } from "./page.js";
import { crawlDelay, decide, parseRobots, type RobotsTxt } from "./robots.js";
import { parseSitemap } from "./sitemap.js";
import { ROBOTS_TOKEN } from "./version.js";

export interface Progress {
  done: number;
  total: number;
  message: string;
}

export interface CrawlOptions {
  mode: "site" | "page";
  maxPages: number;
  budgetMs: number;
  signal?: AbortSignal | undefined;
  onProgress?: ((progress: Progress) => void) | undefined;
}

export interface RobotsState {
  url: string;
  state: "found" | "missing" | "unreachable";
  status: number | null;
  txt: RobotsTxt;
}

export interface SitemapState {
  state: "found" | "missing" | "invalid" | "not_checked";
  url: string | null;
  problem?: string;
  urls: string[];
}

export interface UrlStatus {
  url: string;
  status: number;
  finalUrl: string;
  redirects: Redirect[];
  contentType: string;
}

export interface BrokenLink {
  url: string;
  status: number;
  text: string;
  foundOn: string[];
}

export interface SiteFacts {
  mode: "site" | "page";
  requestedUrl: string;
  startUrl: string;
  origin: string;
  local: boolean;
  robots: RobotsState;
  sitemap: SitemapState;
  llms: { state: "found" | "missing" | "invalid" | "not_checked"; problem?: string };
  start: { status: number; redirects: Redirect[]; challengedBy: string | null; refusedByRobots: boolean; contentType: string };
  pages: PageFacts[];
  statuses: Map<string, UrlStatus>;
  skippedByRobots: string[];
  links: { checked: number; total: number; unverified: number; broken: BrokenLink[] };
  missingPage: UrlStatus | null;
  plainHttp: { status: number; location: string | null } | { closed: true } | null;
  previewImages: Map<string, { status: number; contentType: string } | { failed: string }>;
  stoppedEarly: boolean;
  notes: string[];
  /** Maps the live site's own address onto the local copy being checked. */
  toLocal: (url: string) => string;
}

/** Googlebot reads the first 2 MB of a page, so this does too. */
const PAGE_BYTES = 2 * 1024 * 1024;
export const PAGE_LIMITS = { default: 10, max: 25 } as const;
const LINK_LIMIT = { site: 40, page: 20 };
const SITEMAP_SAMPLE = 10;
/** Addresses that can change something, even on a GET. Never opened. */
const RISKY_PATH = /\/(log-?out|sign-?out|delete|remove|unsubscribe|add-to-cart|cart\/add|checkout)(\/|$|\.)/i;
/** Cloudflare's email protection answers 404 to anything without JavaScript. */
const NOT_REAL_PAGES = /^\/cdn-cgi\//;
const NOT_HTML = /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|mp[34]|webm|zip|gz|docx?|xlsx?|pptx?|csv|xml|json|txt|css|js|woff2?|ics|rss|atom|md)$/i;

export async function crawl(target: URL, fetcher: SafeFetcher, options: CrawlOptions): Promise<SiteFacts> {
  return new Crawler(target, fetcher, options).run();
}

class Crawler {
  private readonly deadline: number;
  private readonly robotsByOrigin = new Map<string, Promise<RobotsState>>();
  private readonly statuses = new Map<string, UrlStatus>();
  private readonly skippedByRobots = new Set<string>();
  private readonly liveHosts = new Set<string>();
  private readonly notes: string[] = [];
  private readonly local: boolean;
  private gapMs = 0;
  private nextSlot = 0;
  private origin: string;
  private stoppedEarly = false;
  private done = 0;
  private total: number;

  constructor(
    private readonly target: URL,
    private readonly fetcher: SafeFetcher,
    private readonly options: CrawlOptions,
  ) {
    this.deadline = Date.now() + options.budgetMs;
    this.local = isLoopbackHost(target.hostname);
    this.origin = target.origin;
    this.total = options.maxPages + 3;
  }

  async run(): Promise<SiteFacts> {
    const { mode } = this.options;
    this.report(`Reading robots.txt and the first page of ${this.target.host}`);
    const first = await this.openStart();
    this.origin = new URL(first.startUrl).origin;
    const robots = await this.robotsFor(this.origin);
    const facts: SiteFacts = {
      mode,
      requestedUrl: this.target.href,
      startUrl: first.startUrl,
      origin: this.origin,
      local: this.local,
      robots,
      sitemap: { state: "not_checked", url: null, urls: [] },
      llms: { state: "not_checked" },
      start: first.start,
      pages: first.page ? [first.page] : [],
      statuses: this.statuses,
      skippedByRobots: [],
      links: { checked: 0, total: 0, unverified: 0, broken: [] },
      missingPage: null,
      plainHttp: null,
      previewImages: new Map(),
      stoppedEarly: false,
      notes: this.notes,
      toLocal: (url) => this.toLocal(url),
    };
    this.learnLiveHost(first.page);
    this.advance(1);

    if (mode === "site") {
      this.report("Reading the sitemap and site files");
      [facts.sitemap, facts.llms] = await Promise.all([this.readSitemap(robots), this.readLlms()]);
    }
    this.advance(1);

    if (first.page) {
      if (mode === "site") await this.readMorePages(facts);
      await this.checkLinksAndExtras(facts);
    }
    facts.skippedByRobots = [...this.skippedByRobots];
    facts.stoppedEarly = this.stoppedEarly;
    if (this.stoppedEarly) this.notes.push(`Time ran out after ${facts.pages.length} ${facts.pages.length === 1 ? "page" : "pages"}, so this is a partial result.`);
    return facts;
  }

  // ---- first page -------------------------------------------------------

  private async openStart() {
    const refused = (contentType = "") => ({
      startUrl: this.target.href,
      page: null,
      start: { status: 0, redirects: [], challengedBy: null, refusedByRobots: true, contentType },
    });
    if (!(await this.robotsAllow(this.target))) return refused();
    let resource: FetchedResource;
    try {
      resource = await this.get(this.target.href, { maxBytes: PAGE_BYTES, timeoutMs: 15_000 });
    } catch (error) {
      if (error instanceof RobotsRefusal) return refused();
      throw error;
    }
    const contentType = resource.headers["content-type"] ?? "";
    const isPage = resource.status >= 200 && resource.status < 300 && looksLikeHtml(contentType, resource.body);
    return {
      startUrl: resource.finalUrl,
      page: isPage ? this.parse(resource) : null,
      start: {
        status: resource.status,
        redirects: resource.redirects,
        challengedBy: resource.status >= 400 ? challengeVendor(resource) : null,
        refusedByRobots: false,
        contentType,
      },
    };
  }

  // ---- robots, sitemap, llms.txt ----------------------------------------

  private robotsFor(origin: string): Promise<RobotsState> {
    let pending = this.robotsByOrigin.get(origin);
    if (!pending) {
      pending = this.loadRobots(origin);
      this.robotsByOrigin.set(origin, pending);
    }
    return pending;
  }

  private async loadRobots(origin: string): Promise<RobotsState> {
    const url = `${origin}/robots.txt`;
    const empty: RobotsTxt = { groups: [], sitemaps: [] };
    try {
      const resource = await this.fetcher.fetch(url, { signal: this.options.signal, accept: "text/plain,*/*;q=0.5", maxBytes: 512_000, timeoutMs: 10_000 });
      if (resource.status >= 500) return { url, state: "unreachable", status: resource.status, txt: empty };
      const text = decodeText(resource);
      if (resource.status >= 400 || /^\s*<(!doctype|html)/i.test(text)) return { url, state: "missing", status: resource.status, txt: empty };
      const txt = parseRobots(text);
      const delay = crawlDelay(txt, ROBOTS_TOKEN);
      if (delay) this.gapMs = Math.max(this.gapMs, delay * 1000);
      return { url, state: "found", status: resource.status, txt };
    } catch (error) {
      if (error instanceof CheckError && error.code === "timeout") return { url, state: "unreachable", status: null, txt: empty };
      throw error;
    }
  }

  private async robotsAllow(url: URL): Promise<boolean> {
    const robots = await this.robotsFor(url.origin);
    // RFC 9309: when robots.txt can't be read because the server is failing,
    // assume nothing may be crawled.
    const allowed = robots.state !== "unreachable" && decide(robots.txt, ROBOTS_TOKEN, url.pathname + url.search).allowed;
    if (!allowed) this.skippedByRobots.add(url.href);
    return allowed;
  }

  private async readSitemap(robots: RobotsState): Promise<SitemapState> {
    const listed = robots.txt.sitemaps.map((entry) => absolute(entry, this.origin)).filter((entry): entry is string => entry !== null);
    for (const entry of listed) this.learnLiveHostFrom(entry);
    const candidates = listed.length > 0 ? listed.slice(0, 2) : [`${this.origin}/sitemap.xml`, `${this.origin}/sitemap_index.xml`];
    let invalid: SitemapState | null = null;
    let unseen: string | null = null;
    for (const candidate of candidates) {
      const url = this.toLocal(candidate);
      if (!(await this.robotsAllow(new URL(url)))) {
        unseen = "robots.txt keeps this tool from opening the sitemap.";
        continue;
      }
      const resource = await this.tryGet(url, { accept: "application/xml,text/xml,*/*;q=0.5", maxBytes: 5_000_000 });
      if (!resource || resource.status >= 400) {
        if (!resource && listed.length === 0) unseen = "The sitemap's address didn't answer.";
        if (listed.length > 0) invalid ??= { state: "invalid", url, problem: `robots.txt points to it, but it answers ${resource?.status ?? "nothing"}.`, urls: [] };
        continue;
      }
      const parsed = parseSitemap(resource.body, resource.headers["content-type"] ?? "");
      if (parsed.kind === "invalid") {
        // A guessed address that returns the site's HTML shell just means there's no sitemap there.
        const guessedHtml = listed.length === 0 && /HTML page/.test(parsed.problem ?? "");
        if (!guessedHtml) invalid ??= { state: "invalid", url, ...(parsed.problem && { problem: parsed.problem }), urls: [] };
        continue;
      }
      let urls = parsed.urls;
      if (parsed.kind === "index") {
        urls = [];
        for (const child of parsed.urls.slice(0, 3)) {
          const part = await this.tryGet(this.toLocal(child), { accept: "application/xml,text/xml,*/*;q=0.5", maxBytes: 5_000_000 });
          if (part && part.status < 400) urls.push(...parseSitemap(part.body, part.headers["content-type"] ?? "").urls);
        }
      }
      if (urls[0]) this.learnLiveHostFrom(urls[0]);
      return { state: "found", url, urls };
    }
    // "There is no sitemap" is only true if every address was asked and said so.
    if (!invalid && unseen) return { state: "not_checked", url: null, problem: unseen, urls: [] };
    return invalid ?? { state: "missing", url: null, urls: [] };
  }

  private async readLlms(): Promise<SiteFacts["llms"]> {
    const resource = await this.tryGet(`${this.origin}/llms.txt`, { accept: "text/plain,text/markdown,*/*;q=0.5", maxBytes: 200_000 });
    if (!resource) return { state: "not_checked", problem: "The file's address couldn't be opened." };
    if (resource.status >= 400) return { state: "missing" };
    const text = decodeText(resource).trim();
    if (looksLikeHtml(resource.headers["content-type"] ?? "", resource.body)) return { state: "missing" };
    if (!/^#\s+\S/m.test(text)) return { state: "invalid", problem: "It has no '# Title' line, which the format requires." };
    return { state: "found" };
  }

  // ---- more pages ---------------------------------------------------------

  private async readMorePages(facts: SiteFacts): Promise<void> {
    const queue: string[] = [];
    const seen = new Set<string>([pageKey(facts.startUrl), pageKey(facts.requestedUrl)]);
    const sections = new Map<string, number>();
    const enqueue = (raw: string) => {
      const href = this.toLocal(raw);
      const url = new URL(href);
      const key = pageKey(href);
      if (url.origin !== this.origin || url.search || seen.has(key) || NOT_HTML.test(url.pathname) || isOffLimits(url)) return;
      seen.add(key);
      queue.push(url.href);
    };
    // Spread across sections so ten blog posts don't crowd out the rest of the site.
    const take = (): string | undefined => {
      let best = -1;
      let lowest = Number.POSITIVE_INFINITY;
      queue.forEach((href, index) => {
        const count = sections.get(section(href)) ?? 0;
        if (count < lowest) [best, lowest] = [index, count];
      });
      const [href] = best >= 0 ? queue.splice(best, 1) : [];
      if (href) sections.set(section(href), (sections.get(section(href)) ?? 0) + 1);
      return href;
    };

    for (const link of facts.pages[0]?.links ?? []) enqueue(link.href);
    for (const url of facts.sitemap.urls.slice(0, 500)) if (absolute(url, this.origin)) enqueue(absolute(url, this.origin) ?? "");

    while (facts.pages.length < this.options.maxPages && !this.outOfTime()) {
      const batch: string[] = [];
      while (batch.length < Math.min(4, this.options.maxPages - facts.pages.length)) {
        const next = take();
        if (!next) break;
        batch.push(next);
      }
      if (batch.length === 0) break;
      const read = await Promise.all(batch.map((href) => this.readOne(href)));
      for (const page of read) {
        if (!page || facts.pages.some((known) => pageKey(known.url) === pageKey(page.url))) continue;
        facts.pages.push(page);
        this.advance(1);
        for (const link of page.links) enqueue(link.href);
      }
      this.report(`Read ${facts.pages.length} of up to ${this.options.maxPages} pages`);
    }
    if (queue.length > 0 && !this.stoppedEarly) {
      this.notes.push(`Read ${facts.pages.length} pages. At least ${queue.length} more were found but not read.${facts.pages.length < PAGE_LIMITS.max ? " Raise max_pages to cover more." : ""}`);
    }
  }

  private async readOne(href: string): Promise<PageFacts | null> {
    const resource = await this.tryGet(href, { maxBytes: PAGE_BYTES });
    if (!resource || resource.status < 200 || resource.status >= 300) return null;
    if (new URL(resource.finalUrl).origin !== this.origin) return null;
    return looksLikeHtml(resource.headers["content-type"] ?? "", resource.body) ? this.parse(resource) : null;
  }

  // ---- links and single-request checks --------------------------------------

  private async checkLinksAndExtras(facts: SiteFacts): Promise<void> {
    this.total = this.done + 2;
    this.report("Checking internal links");
    await this.checkLinks(facts);
    this.advance(1);
    this.report("Checking preview images and redirects");
    const jobs: Promise<unknown>[] = [this.checkPreviewImages(facts)];
    if (facts.mode === "site") {
      jobs.push(this.checkMissingPage(facts));
      if (!facts.local && this.origin.startsWith("https:")) jobs.push(this.checkPlainHttp(facts));
    }
    jobs.push(this.checkCanonicalTargets(facts));
    await Promise.all(jobs);
    this.advance(1);
    this.report("Scoring");
  }

  private async checkLinks(facts: SiteFacts): Promise<void> {
    const candidates = new Map<string, { text: string; foundOn: Set<string> }>();
    const host = bareHost(new URL(this.origin).host);
    for (const page of facts.pages) {
      for (const link of page.links) {
        const href = this.toLocal(link.href);
        const url = new URL(href);
        if (bareHost(url.host) !== host || isOffLimits(url)) continue;
        const entry = candidates.get(href) ?? { text: link.text, foundOn: new Set<string>() };
        entry.text ||= link.text;
        entry.foundOn.add(page.url);
        candidates.set(href, entry);
      }
    }
    // Links that appear on the most pages do the most damage, so check them first.
    const ordered = [...candidates].sort((a, b) => b[1].foundOn.size - a[1].foundOn.size);
    // A site that asks for a pause between requests gets one, so fewer links fit.
    const limit = this.gapMs > 0 ? Math.min(LINK_LIMIT[facts.mode], Math.max(3, Math.floor(10_000 / this.gapMs))) : LINK_LIMIT[facts.mode];
    let newRequests = 0;
    facts.links.total = ordered.length;

    const check = async ([href, { text, foundOn }]: (typeof ordered)[number]) => {
      let status = this.statuses.get(href);
      if (!status) {
        if (newRequests >= limit || this.outOfTime()) return;
        newRequests += 1;
        status = (await this.probe(href)) ?? undefined;
      }
      if (!status) {
        facts.links.unverified += 1;
        return;
      }
      facts.links.checked += 1;
      if (status.status === 404 || status.status === 410 || status.status >= 500) {
        facts.links.broken.push({ url: href, status: status.status, text, foundOn: [...foundOn] });
      } else if (status.status >= 400) {
        // 401, 403 and 429 usually mean "not for tools", not "broken".
        facts.links.checked -= 1;
        facts.links.unverified += 1;
      }
    };
    await eachLimit(ordered, 4, check);
    const { checked, total } = facts.links;
    if (checked < total) {
      this.notes.push(`${checked} of ${total} internal links were checked.${this.gapMs > 0 ? ` This site's robots.txt asks for ${this.gapMs / 1000} seconds between requests, so only a few fit.` : ""}`);
    }

    if (facts.mode === "site") {
      const sample = facts.sitemap.urls
        .map((url) => absolute(url, this.origin))
        .filter((url): url is string => url !== null)
        .map((url) => this.toLocal(url))
        .filter((url) => new URL(url).origin === this.origin && !this.statuses.has(url) && !isOffLimits(new URL(url)));
      await eachLimit(spread(sample, SITEMAP_SAMPLE), 4, async (url) => {
        if (!this.outOfTime()) await this.probe(url);
      });
    }
  }

  private async checkPreviewImages(facts: SiteFacts): Promise<void> {
    const images = new Set<string>();
    for (const page of facts.pages) {
      const image = absolute(page.openGraph["og:image"] ?? "", page.url);
      if (image) images.add(this.toLocal(image));
    }
    await eachLimit([...images].slice(0, 4), 2, async (url) => {
      try {
        if (!(await this.robotsAllow(new URL(url)))) return;
        const resource = await this.fetcher.fetch(url, { signal: this.options.signal, accept: "image/*,*/*;q=0.5", maxBytes: 4_096, timeoutMs: 8_000 });
        facts.previewImages.set(url, { status: resource.status, contentType: resource.headers["content-type"] ?? "" });
      } catch (error) {
        this.throwIfCancelled();
        facts.previewImages.set(url, { failed: error instanceof CheckError ? error.message : "It didn't load." });
      }
    });
  }

  private async checkMissingPage(facts: SiteFacts): Promise<void> {
    const url = `${this.origin}/findable-check-${randomBytes(6).toString("hex")}`;
    const resource = await this.tryGet(url, { maxBytes: 64_000 });
    if (resource) facts.missingPage = this.statuses.get(url) ?? null;
  }

  private async checkPlainHttp(facts: SiteFacts): Promise<void> {
    const url = `http://${new URL(this.origin).host}/`;
    if (!decide(facts.robots.txt, ROBOTS_TOKEN, "/").allowed) return;
    try {
      const resource = await this.fetcher.fetch(url, { signal: this.options.signal, maxRedirects: 0, maxBytes: 1_024, timeoutMs: 8_000 });
      facts.plainHttp = { status: resource.status, location: resource.headers["location"] ?? null };
    } catch (error) {
      this.throwIfCancelled();
      if (error instanceof CheckError && error.code === "connection_failed") facts.plainHttp = { closed: true };
    }
  }

  private async checkCanonicalTargets(facts: SiteFacts): Promise<void> {
    const targets = new Set<string>();
    for (const page of facts.pages) {
      const canonical = absolute(page.canonicals[0] ?? "", page.url);
      if (!canonical) continue;
      const local = this.toLocal(canonical);
      if (new URL(local).origin === this.origin && !this.statuses.has(local)) targets.add(local);
    }
    await eachLimit([...targets].slice(0, 5), 2, async (url) => {
      await this.probe(url);
    });
  }

  // ---- plumbing -----------------------------------------------------------

  private async get(url: string, options: FetchOptions): Promise<FetchedResource> {
    await this.waitForSlot();
    const resource = await this.fetcher.fetch(url, {
      ...options,
      signal: this.options.signal,
      beforeRedirect: async (next) => {
        if (!(await this.robotsAllow(next))) throw new RobotsRefusal(next.href);
      },
    });
    const status: UrlStatus = {
      url,
      status: resource.status,
      finalUrl: resource.finalUrl,
      redirects: resource.redirects,
      contentType: resource.headers["content-type"] ?? "",
    };
    this.statuses.set(url, status);
    if (!this.statuses.has(resource.finalUrl)) this.statuses.set(resource.finalUrl, { ...status, url: resource.finalUrl, redirects: [] });
    return resource;
  }

  /** Like get, but a page that can't be read is a null, not an error. Cancellation still stops everything. */
  private async tryGet(url: string, options: FetchOptions): Promise<FetchedResource | null> {
    this.throwIfCancelled();
    if (this.outOfTime()) return null;
    try {
      if (!(await this.robotsAllow(new URL(url)))) return null;
      return await this.get(url, options);
    } catch {
      this.throwIfCancelled();
      return null;
    }
  }

  /** HEAD first. A failure is confirmed with a GET, because plenty of servers answer HEAD wrongly. */
  private async probe(url: string): Promise<UrlStatus | null> {
    const known = this.statuses.get(url);
    if (known) return known;
    const head = await this.tryGet(url, { method: "HEAD", timeoutMs: 8_000 });
    if (head && head.status < 400) return this.statuses.get(url) ?? null;
    this.statuses.delete(url);
    const body = await this.tryGet(url, { maxBytes: 1_024, timeoutMs: 8_000 });
    return body ? (this.statuses.get(url) ?? null) : null;
  }

  private parse(resource: FetchedResource): PageFacts {
    return readPage(decodeText(resource), resource.finalUrl, {
      status: resource.status,
      xRobotsTag: resource.headers["x-robots-tag"],
      truncated: resource.truncated,
    });
  }

  private async waitForSlot(): Promise<void> {
    if (this.gapMs === 0) return;
    const now = Date.now();
    const slot = Math.max(now, this.nextSlot);
    this.nextSlot = slot + this.gapMs;
    if (slot > this.deadline) {
      this.stoppedEarly = true;
      throw new CheckError("timeout", "The site's crawl-delay leaves no time for more pages.", "Check fewer pages.");
    }
    if (slot > now) await sleep(slot - now, this.options.signal);
  }

  private outOfTime(): boolean {
    if (Date.now() < this.deadline) return false;
    this.stoppedEarly = true;
    return true;
  }

  private throwIfCancelled(): void {
    if (this.options.signal?.aborted) throw cancelled();
  }

  private advance(steps: number): void {
    this.done += steps;
  }

  private report(message: string): void {
    this.throwIfCancelled();
    this.options.onProgress?.({ done: this.done, total: Math.max(this.total, this.done + 1), message });
  }

  // A site checked on localhost still names its live address in canonicals,
  // sitemaps and preview images. Those are right, so treat them as this copy.
  private learnLiveHost(page: PageFacts | null): void {
    const canonical = absolute(page?.canonicals[0] ?? "", this.origin);
    if (canonical) this.learnLiveHostFrom(canonical);
  }

  private learnLiveHostFrom(url: string): void {
    if (!this.local) return;
    const { hostname, host } = new URL(url);
    if (!isLoopbackHost(hostname)) this.liveHosts.add(bareHost(host));
  }

  private toLocal(href: string): string {
    if (!this.local) return href;
    const url = new URL(href);
    return this.liveHosts.has(bareHost(url.host)) ? `${this.origin}${url.pathname}${url.search}` : href;
  }
}

class RobotsRefusal extends CheckError {
  constructor(url: string) {
    super("connection_failed", `robots.txt asks tools not to open ${url}.`, `Allow ${ROBOTS_TOKEN} in robots.txt to check it.`);
  }
}

export function absolute(href: string, base: string): string | null {
  if (!href.trim()) return null;
  try {
    const url = new URL(href.trim(), base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

/** /about, /about/ and /index.html versions count as one page. */
export function pageKey(href: string): string {
  const url = new URL(href);
  const path = url.pathname.replace(/\/index\.html?$/i, "/").replace(/\/+$/, "");
  return `${bareHost(url.host)}${path}${url.search}`;
}

export function bareHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

function section(href: string): string {
  const parts = new URL(href).pathname.split("/").filter(Boolean);
  return parts.length > 1 ? (parts[0] ?? "") : "";
}

function isOffLimits(url: URL): boolean {
  return RISKY_PATH.test(url.pathname) || NOT_REAL_PAGES.test(url.pathname);
}

function looksLikeHtml(contentType: string, body: Buffer): boolean {
  if (/html/i.test(contentType)) return true;
  return contentType === "" && /^\s*<(!doctype html|html|head|body)/i.test(body.subarray(0, 512).toString("latin1"));
}

function challengeVendor(resource: FetchedResource): string | null {
  const { headers } = resource;
  const body = resource.body.subarray(0, 4_096).toString("latin1");
  if (headers["cf-mitigated"] || (/cloudflare/i.test(headers["server"] ?? "") && /just a moment|challenge-platform|attention required/i.test(body))) return "Cloudflare";
  if (headers["x-vercel-mitigated"]) return "Vercel";
  if (headers["x-datadome"]) return "DataDome";
  if (/akamai/i.test(headers["server"] ?? "") && resource.status === 403) return "Akamai";
  return null;
}

/** Picks evenly across the list instead of only its start. */
function spread<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items;
  return Array.from({ length: count }, (_, index) => items[Math.floor((index * items.length) / count)] as T);
}

async function eachLimit<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  const iterator = items.values();
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (const item of iterator) await work(item);
    }),
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
