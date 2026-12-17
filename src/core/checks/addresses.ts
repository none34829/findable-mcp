import { absolute, bareHost, pageKey, type SiteFacts, type UrlStatus } from "../crawl.js";
import type { PageFacts } from "../page.js";
import { quoteSite } from "../quote.js";
import { fail, measured, pass, plural, quoted, skip, unread, type Check, type FindingDraft } from "./types.js";

/** Do the site's addresses, links and sitemap agree with each other? */

const DOCS = {
  sitemap: "https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap",
  canonical: "https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls",
  links: "https://developers.google.com/search/docs/crawling-indexing/links-crawlable",
  soft404: "https://developers.google.com/search/docs/crawling-indexing/troubleshoot-crawling-errors",
  https: "https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes",
  redirects: "https://developers.google.com/search/docs/crawling-indexing/301-redirects",
} as const;

const isDead = (status: number) => status === 404 || status === 410 || status >= 500;
const hostOf = (href: string) => bareHost(new URL(href).host);

const sitemap: Check = {
  id: "sitemap",
  category: "found",
  weight: 5,
  title: "There is a sitemap and it can be read",
  run(site) {
    const { state, url, problem } = site.sitemap;
    if (state === "not_checked") return skip(problem ?? "Only checked when the whole site is.");
    if (state === "found") return pass;
    if (state === "invalid") {
      return fail(1, {
        severity: "medium",
        title: "The sitemap can't be used",
        evidence: [measured("Problem", problem ?? "It couldn't be read.", url ?? undefined)],
        why: "Search engines use the sitemap to find pages that aren't well linked. A broken one is ignored.",
        fix: "Publish valid XML at that address, then open it in a browser to confirm it lists your pages.",
        learnMore: DOCS.sitemap,
      });
    }
    return fail(1, {
      severity: "medium",
      title: "No sitemap was found",
      evidence: [measured("Looked at", "robots.txt, /sitemap.xml and /sitemap_index.xml", site.origin)],
      why: "Google can still find pages by following links. A sitemap gets new and poorly linked pages found sooner.",
      fix: `Create /sitemap.xml listing your public pages, then add "Sitemap: ${site.origin}/sitemap.xml" to robots.txt. Most site builders have a setting for this.`,
      learnMore: DOCS.sitemap,
    });
  },
};

const sitemapUrls: Check = {
  id: "sitemap-urls",
  category: "found",
  weight: 5,
  title: "Pages in the sitemap load directly",
  run(site) {
    if (site.sitemap.state !== "found") return skip("There was no readable sitemap.");
    const listed = site.sitemap.urls
      .map((url) => absolute(url, site.origin))
      .filter((url): url is string => url !== null)
      .map((url) => site.toLocal(url));
    const foreign = listed.filter((url) => hostOf(url) !== hostOf(site.origin));
    if (listed.length > 0 && foreign.length === listed.length) {
      return fail(1, {
        severity: "medium",
        title: "The sitemap lists pages on a different domain",
        evidence: [quoted("First entry", foreign[0] ?? "", site.sitemap.url ?? undefined)],
        why: "Search engines ignore sitemap entries for other domains, so this sitemap does nothing for this site.",
        fix: `Change the addresses in the sitemap to start with ${site.origin}. This usually comes from a site address setting left on an old or test domain.`,
        learnMore: DOCS.sitemap,
      });
    }
    const opened = listed.map((url) => site.statuses.get(url)).filter((status): status is UrlStatus => status !== undefined);
    if (opened.length === 0) return skip("None of the sitemap's pages were opened.");
    const bad = opened.filter(({ status, redirects }) => isDead(status) || redirects.length > 0);
    if (bad.length === 0) return pass;
    return fail(bad.length / opened.length, {
      severity: "medium",
      title: `${plural(bad.length, "sitemap address", "sitemap addresses")} ${bad.length === 1 ? "doesn't" : "don't"} load directly`,
      pages: bad.map(({ url }) => url),
      evidence: bad.slice(0, 4).map(({ url, status, finalUrl, redirects }) => measured("Answer", redirects[0] ? `${redirects[0].status} redirect to ${quoteSite(finalUrl, 100)}` : `HTTP ${status}`, url)),
      why: `${opened.length} of ${site.sitemap.urls.length} sitemap entries were opened. Dead and redirected entries waste crawling and make the sitemap less useful.`,
      fix: "Replace each one with the final address, or remove it.",
      learnMore: DOCS.sitemap,
    });
  },
};

interface Tagged {
  page: PageFacts;
  href: string;
  target: string;
}

const canonical: Check = {
  id: "canonical",
  category: "found",
  weight: 10,
  title: "Canonical tags point where they should",
  run(site) {
    const missing = unread(site);
    if (missing) return missing;
    const tagged = site.pages.filter((page) => page.canonicals.length > 0);
    if (tagged.length === 0) return skip("No page has a canonical tag.");

    const several = tagged.filter((page) => new Set(page.canonicals.map((href) => absolute(href, page.url))).size > 1);
    const single = tagged.filter((page) => !several.includes(page)).map((page) => ({ page, href: page.canonicals[0] ?? "", target: absolute(page.canonicals[0] ?? "", page.url) }));
    const unusable = single.filter(({ target }) => target === null);
    const usable: Tagged[] = single.flatMap(({ page, href, target }) => (target === null ? [] : [{ page, href, target: site.toLocal(target) }]));
    const elsewhere = usable.filter(({ page, target }) => hostOf(target) !== hostOf(page.url));
    const dead = usable.filter(({ target }) => isDead(site.statuses.get(target)?.status ?? 0));

    const findings: FindingDraft[] = [];
    if (several.length > 0) {
      findings.push({
        severity: "high",
        title: "A page has two canonical tags that disagree",
        pages: several.map(({ url }) => url),
        evidence: several.slice(0, 2).map((page) => quoted("Canonicals", page.canonicals.join(" and "), page.url)),
        why: "When canonical tags conflict, search engines can ignore them all. The usual cause is a theme and a plugin both adding one.",
        fix: "Keep one tag with the page's own address, and find what adds the other.",
      });
    }
    if (unusable.length > 0) {
      findings.push({
        severity: "medium",
        title: "A canonical tag is empty or not an address",
        pages: unusable.map(({ page }) => page.url),
        evidence: unusable.slice(0, 2).map(({ page, href }) => quoted("href", href || "(empty)", page.url)),
        why: "It can't be used, so the page loses the signal the tag was meant to give.",
        fix: "Put the page's full address in the tag.",
      });
    }
    if (elsewhere.length > 0) {
      findings.push({
        severity: "high",
        title: "Canonical tags point to a different domain",
        pages: elsewhere.map(({ page }) => page.url),
        evidence: elsewhere.slice(0, 2).map(({ page, target }) => quoted("Canonical", target, page.url)),
        why: "This says the real page lives on the other domain, so this one can be dropped from results. It's right only for content republished from there.",
        fix: "Change the canonical to the page's own address. Check the site address setting in your CMS or build config.",
      });
    }
    findings.push(...sharedTargets(usable.filter((entry) => !elsewhere.includes(entry))));
    if (dead.length > 0) {
      findings.push({
        severity: "high",
        title: "A canonical tag points to a page that doesn't load",
        pages: dead.map(({ page }) => page.url),
        evidence: dead.slice(0, 2).map(({ page, target }) => quoted(`Answers HTTP ${site.statuses.get(target)?.status}`, target, page.url)),
        why: "It names an original that doesn't exist.",
        fix: "Point it at the page's own working address.",
      });
    }
    if (findings.length === 0) return pass;
    const affected = new Set(findings.flatMap(({ pages }) => pages ?? []));
    return fail(affected.size / site.pages.length, ...findings.map((finding) => ({ learnMore: DOCS.canonical, ...finding })));
  },
};

/**
 * One page deferring to another is normal. Several different pages deferring
 * to the same one is a template with an address written into it.
 */
function sharedTargets(entries: Tagged[]): FindingDraft[] {
  const groups = new Map<string, Tagged[]>();
  for (const entry of entries) {
    const key = pageKey(entry.target);
    if (key === pageKey(entry.page.url)) continue;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.values()]
    .filter((group) => new Set(group.map(({ page }) => `${page.title}|${page.h1s[0] ?? ""}`)).size > 1)
    .map((group) => ({
      severity: "high" as const,
      title: `${group.length} different pages name the same page as their original`,
      pages: group.map(({ page }) => page.url),
      evidence: group.slice(0, 3).map(({ page, target }) => quoted("Canonical", target, page.url)),
      why: "Google may keep only the named page and drop the rest from results.",
      fix: "Each page's canonical should be its own address. The template probably has one address written into it.",
    }));
}

const canonicalPresent: Check = {
  id: "canonical-present",
  category: "found",
  weight: 2,
  title: "Pages have a canonical tag",
  run(site) {
    const missing = unread(site);
    if (missing) return missing;
    const without = site.pages.filter((page) => page.canonicals.length === 0);
    const example = without[0];
    if (!example) return pass;
    return fail(without.length / site.pages.length, {
      severity: "low",
      title: `${plural(without.length, "page has", "pages have")} no canonical tag`,
      pages: without.map(({ url }) => url),
      evidence: [measured("Looked for", 'link rel="canonical", found none', example.url)],
      why: "If the same page can be reached at more than one address (with tracking codes, say), Google has to guess which one to show.",
      fix: `Add one to each page with its own address, for example: <link rel="canonical" href="${example.url}">`,
      learnMore: DOCS.canonical,
    });
  },
};

const brokenLinks: Check = {
  id: "broken-links",
  category: "found",
  weight: 10,
  title: "Internal links work",
  run(site) {
    const missing = unread(site);
    if (missing) return missing;
    const { broken, checked, total } = site.links;
    if (checked === 0) return skip(total === 0 ? "No internal links were found in the HTML." : "None of the links could be checked.");
    if (broken.length === 0) return pass;
    const widespread = broken.length >= 3 || broken.some(({ foundOn }) => foundOn.length > 2);
    return fail(Math.max(0.3, (broken.length / checked) * 5), {
      severity: widespread ? "high" : "medium",
      title: `${plural(broken.length, "internal link")} ${broken.length === 1 ? "leads" : "lead"} nowhere`,
      pages: [...new Set(broken.flatMap(({ foundOn }) => foundOn))],
      evidence: broken
        .slice(0, 6)
        .map(({ url, status, text, foundOn }) => quoted(`HTTP ${status}, linked from ${plural(foundOn.length, "page")}`, `${text ? `"${text}" ` : ""}${url}`, foundOn[0], 200)),
      why: `${checked} of ${total} internal links were checked, and each failure was confirmed with a second request. Visitors and crawlers both hit a dead end.`,
      fix: "Correct each link, or redirect the old address to the page that replaced it.",
      learnMore: DOCS.links,
    });
  },
};

const missingPages: Check = {
  id: "missing-pages",
  category: "found",
  weight: 5,
  title: "Addresses that don't exist answer 404",
  run(site) {
    const result = site.missingPage;
    if (!result) return skip(site.mode === "page" ? "Only checked when the whole site is." : "The test request didn't complete.");
    if (result.status >= 400) return pass;
    const redirect = result.redirects[0];
    return fail(1, {
      severity: "medium",
      title: "Made-up addresses are treated as real pages",
      pages: [result.url],
      evidence: [measured("An address that can't exist answered", redirect ? `${redirect.status} redirect to ${quoteSite(result.finalUrl, 100)}` : "HTTP 200", result.url)],
      why: "Google calls this a soft 404. Crawlers spend time on junk addresses, and old or mistyped links never show up as broken.",
      fix: "Return HTTP status 404 for unknown addresses. On most hosts, adding a real 404 page does it. In a single-page app, have the server send the 404 status with the shell.",
      learnMore: DOCS.soft404,
    });
  },
};

const https: Check = {
  id: "https",
  category: "found",
  weight: 5,
  title: "Visitors always end up on https",
  run(site) {
    if (site.local) return skip("Not meaningful on a local copy.");
    if (site.origin.startsWith("http:")) return fail(1, servedInsecurely(site));
    const result = site.plainHttp;
    if (!result) return skip(site.mode === "page" ? "Only checked when the whole site is." : "The plain http address didn't answer clearly.");
    if ("closed" in result || result.status >= 400 || /^https:/i.test(result.location ?? "")) return pass;
    const address = `http://${new URL(site.origin).host}/`;
    return fail(1, {
      severity: "medium",
      title: "The http address doesn't send visitors to https",
      pages: [address],
      evidence: [measured("Answer", `HTTP ${result.status}${result.location ? ` to ${quoteSite(result.location, 100)}` : " with no redirect"}`, address)],
      why: "The same site exists at two addresses, one of them insecure. Links and ranking signals can get split between them.",
      fix: 'Redirect all http requests to the same address on https with a 301. Most hosts have a "force HTTPS" switch.',
      learnMore: DOCS.https,
    });
  },
};

const servedInsecurely = (site: SiteFacts): FindingDraft => ({
  severity: "high",
  title: "The site is served without https",
  pages: [site.startUrl],
  evidence: [measured("Final address", quoteSite(site.startUrl))],
  why: 'Browsers mark it "Not secure", and Google prefers the https version when both exist.',
  fix: "Turn on a certificate (most hosts include one free) and redirect every http address to https.",
  learnMore: DOCS.https,
});

const redirects: Check = {
  id: "redirects",
  category: "found",
  weight: 2,
  title: "The address loads without a chain of redirects",
  run(site) {
    if (site.start.refusedByRobots) return skip("The page wasn't opened.");
    const hops = site.start.redirects;
    if (hops.length < 2) return pass;
    return fail(1, {
      severity: "low",
      title: `Opening this address takes ${hops.length} redirects`,
      pages: [site.requestedUrl],
      evidence: [quoted("Path", [hops[0]?.from, ...hops.map(({ to }) => to)].join(" → "), undefined, 300)],
      why: "Every hop slows the first visit, and crawlers give up on long chains.",
      fix: `Redirect straight to ${site.startUrl} in one step.`,
      learnMore: DOCS.redirects,
    });
  },
};

export const addressChecks: Check[] = [sitemap, sitemapUrls, canonical, canonicalPresent, brokenLinks, missingPages, https, redirects];
