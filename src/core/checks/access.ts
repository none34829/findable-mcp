import { absolute, pageKey, type SiteFacts } from "../crawl.js";
import { noindexSource, type PageFacts } from "../page.js";
import { AI_CRAWLERS, SEARCH_ENGINES, decide, type RobotsDecision } from "../robots.js";
import { ROBOTS_TOKEN } from "../version.js";
import { fail, measured, pass, plural, quoted, skip, unread, type Check, type FindingDraft } from "./types.js";

/** Can a crawler get in at all, and is it told to keep the page? */

const DOCS = {
  robots: "https://developers.google.com/search/docs/crawling-indexing/robots/intro",
  robotsStatus: "https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt",
  noindex: "https://developers.google.com/search/docs/crawling-indexing/block-indexing",
  openai: "https://developers.openai.com/api/docs/bots",
} as const;

const pathOf = (href: string) => {
  const url = new URL(href);
  return url.pathname + url.search;
};

const ruleEvidence = (site: SiteFacts, decision: RobotsDecision, label: string) =>
  quoted(`${label}, robots.txt line ${decision.rule?.line ?? "?"}`, `User-agent: ${decision.matchedAgent} / ${decision.rule?.allow ? "Allow" : "Disallow"}: ${decision.rule?.path ?? ""}`, site.robots.url);

const names = (bots: readonly { token: string }[]) => bots.map(({ token }) => token).join(", ");

const startPage: Check = {
  id: "start-page",
  category: "found",
  weight: 20,
  title: "The page loads for a tool that says who it is",
  run(site) {
    const { status, challengedBy, refusedByRobots, contentType } = site.start;
    if (refusedByRobots) return skip("robots.txt asks tools like this one not to open the page.");
    if (site.pages.length > 0) return pass;
    const page = site.startUrl;
    if (challengedBy) {
      return fail(1, {
        severity: "high",
        title: `${challengedBy} stopped this check with a bot challenge`,
        pages: [page],
        evidence: [measured("Answer", `HTTP ${status} with a ${challengedBy} challenge page`, page)],
        why: "A person in a browser probably gets in, and Google's crawler is often let through. AI crawlers may be hitting the same wall this tool did. This check can't see which ones.",
        fix: `Open ${challengedBy}'s bot settings and confirm that verified crawlers such as OAI-SearchBot, Claude-SearchBot and PerplexityBot are allowed. Then look for those names in the firewall log.`,
      });
    }
    if (status >= 200 && status < 300) {
      return fail(1, {
        severity: "blocker",
        title: "The address doesn't return a web page",
        pages: [page],
        evidence: [quoted("Content-Type", contentType || "(none sent)", page)],
        why: "Search engines index HTML pages. This address returned something else.",
        fix: "If it should be a page, send it with Content-Type: text/html. Otherwise check the address of the page itself.",
      });
    }
    const refused = status === 401 || status === 403;
    return fail(1, {
      severity: "blocker",
      title: `The page answers with an error (HTTP ${status})`,
      pages: [page],
      evidence: [measured("Answer", `HTTP ${status}`, page)],
      why: "A page that answers with an error isn't indexed, and one that was indexed drops out if it continues.",
      fix: refused
        ? "If the page is meant to be public, find the rule that refuses unknown visitors (firewall, password or country block) and let crawlers through."
        : status >= 500
          ? "Check the server logs for this address. The server is failing, not refusing."
          : "Restore the page, or redirect this address to the one that replaced it.",
    });
  },
};

const robotsReadable: Check = {
  id: "robots-readable",
  category: "found",
  weight: 10,
  title: "robots.txt can be read, or is cleanly absent",
  run(site) {
    if (site.robots.state !== "unreachable") return pass;
    return fail(1, {
      severity: "high",
      title: "robots.txt is failing, so crawlers stay away",
      evidence: [measured("Answer", site.robots.status ? `HTTP ${site.robots.status}` : "No answer within 10 seconds", site.robots.url)],
      why: "When robots.txt gives a server error, Google stops crawling the whole site at first. A missing file (404) would be fine. An error is not.",
      fix: "Make /robots.txt return 200 with your rules, or a plain 404 if you have none.",
      learnMore: DOCS.robotsStatus,
    });
  },
};

const searchRobots: Check = {
  id: "search-robots",
  category: "found",
  weight: 20,
  title: "robots.txt lets Google and Bing in",
  run(site) {
    if (site.robots.state === "unreachable") return skip("robots.txt couldn't be read.");
    const path = pathOf(site.startUrl);
    const blocked = SEARCH_ENGINES.map((engine) => ({ ...engine, decision: decide(site.robots.txt, engine.token, path) })).filter(({ decision }) => !decision.allowed);
    const first = blocked[0];
    if (first) {
      const google = blocked.some(({ token }) => token === "Googlebot");
      return fail(google ? 1 : 0.5, {
        severity: google ? "blocker" : "high",
        title: `robots.txt blocks ${blocked.map(({ token }) => token).join(" and ")} from this page`,
        pages: [site.startUrl],
        evidence: blocked.map(({ token, decision }) => ruleEvidence(site, decision, token)),
        why: `${blocked.map(({ product }) => product).join(", and ")} can't read the page, so at best it appears as a bare link with no description. This is often left over from a staging site.`,
        fix:
          first.decision.matchedAgent === "*"
            ? 'Remove that Disallow line, or narrow it to the folders you want kept private. To let everything in, use "User-agent: *" followed by "Allow: /".'
            : `Remove the group that names ${blocked.map(({ token }) => token).join(" and ")}.`,
        learnMore: DOCS.robots,
      });
    }
    const contradictions = site.sitemap.urls
      .map((url) => absolute(url, site.origin))
      .filter((url): url is string => url !== null)
      .map((url) => site.toLocal(url))
      .filter((url) => new URL(url).origin === site.origin)
      .map((url) => ({ url, decision: decide(site.robots.txt, "Googlebot", pathOf(url)) }))
      .filter(({ decision }) => !decision.allowed);
    const example = contradictions[0];
    if (!example) return pass;
    return fail(0.3, {
      severity: "medium",
      title: `${plural(contradictions.length, "page")} in the sitemap ${contradictions.length === 1 ? "is" : "are"} blocked by robots.txt`,
      pages: contradictions.map(({ url }) => url),
      evidence: [ruleEvidence(site, example.decision, "Rule that blocks it")],
      why: 'The sitemap says "please list this" and robots.txt says "don\'t open this". Google obeys robots.txt, so these pages can\'t rank on their content.',
      fix: "Decide which one is right for each page. Take it out of the sitemap, or remove the rule that blocks it.",
      learnMore: DOCS.robots,
    });
  },
};

const aiRobots: Check = {
  id: "ai-robots",
  category: "found",
  weight: 10,
  title: "robots.txt lets AI search crawlers in",
  run(site) {
    if (site.robots.state === "unreachable") return skip("robots.txt couldn't be read.");
    const path = pathOf(site.startUrl);
    const blocked = AI_CRAWLERS.map((crawler) => ({ ...crawler, decision: decide(site.robots.txt, crawler.token, path) })).filter(({ decision }) => !decision.allowed);
    const answering = blocked.filter(({ role }) => role !== "training");
    if (answering.length === 0) return { kind: "pass", notes: blocked.length > 0 ? [trainingNote(site, blocked)] : [] };

    const search = answering.filter(({ role }) => role === "search");
    const shown = search.length > 0 ? search : answering;
    const others = answering.filter((bot) => !shown.includes(bot));
    const general = shown.every(({ decision }) => decision.matchedAgent === "*");
    return fail(search.length > 0 ? 1 : 0.4, {
      severity: search.length > 0 ? "high" : "medium",
      title: `robots.txt blocks ${names(shown)}`,
      pages: [site.startUrl],
      evidence: shown.slice(0, 3).map(({ token, decision }) => ruleEvidence(site, decision, token)),
      why: `${shown.map(({ product }) => product).join(", ")} can't read the page, so it won't be used as a source there.${others.length > 0 ? ` Also blocked: ${names(others)}.` : ""}`,
      fix: general
        ? 'These bots fall under the general "User-agent: *" rule. Remove that rule, or add a group for each bot you want with "Allow: /".'
        : "Remove those groups. You can still refuse model training: keep \"Disallow: /\" for GPTBot and ClaudeBot only.",
      learnMore: DOCS.openai,
    });
  },
};

function trainingNote(site: SiteFacts, training: ((typeof AI_CRAWLERS)[number] & { decision: RobotsDecision })[]): FindingDraft {
  return {
    severity: "info",
    title: `Crawlers that collect AI training data are blocked (${names(training)})`,
    evidence: training.slice(0, 2).map(({ token, decision }) => ruleEvidence(site, decision, token)),
    why: "This is a choice, not a fault. It asks for the site's text to be kept out of model training. The crawlers behind AI search answers are separate and are allowed here.",
    fix: "Nothing to fix if it's on purpose.",
    learnMore: DOCS.openai,
  };
}

const noindex: Check = {
  id: "noindex",
  category: "found",
  weight: 20,
  title: "No page tells search engines to leave it out",
  run(site) {
    const missing = unread(site);
    if (missing) return missing;
    const marked = site.pages.map((page) => ({ page, source: noindexSource(page) })).filter((entry): entry is { page: PageFacts; source: string } => entry.source !== null);
    if (marked.length === 0) return pass;
    const start = marked.some(({ page }) => page === site.pages[0]);
    const listed = new Set(
      site.sitemap.urls
        .map((url) => absolute(url, site.origin))
        .filter((url): url is string => url !== null)
        .map((url) => pageKey(site.toLocal(url))),
    );
    const contradicted = marked.some(({ page }) => listed.has(pageKey(page.url)));
    const one = marked.length === 1;
    return fail(start ? 1 : marked.length / site.pages.length, {
      severity: start ? "blocker" : contradicted ? "high" : "medium",
      title: `${plural(marked.length, "page")} ${one ? "tells" : "tell"} search engines not to list ${one ? "it" : "them"}${start && site.pages.length > 1 ? ", including the first one" : ""}`,
      pages: marked.map(({ page }) => page.url),
      evidence: marked.slice(0, 3).map(({ page, source }) => quoted("Found", source, page.url)),
      why: `A noindex tag takes the page out of Google and Bing.${contradicted && !start ? " At least one of these is also in the sitemap, which asks for the opposite." : ""}`,
      fix: "If the page should be found, remove the noindex. If it's hidden on purpose (a thank-you page, say), leave it and take it out of the sitemap.",
      learnMore: DOCS.noindex,
    });
  },
};

export const accessChecks: Check[] = [startPage, robotsReadable, searchRobots, aiRobots, noindex];

export const refusedNote = (site: SiteFacts) =>
  site.robots.state === "unreachable"
    ? "Pages weren't opened. robots.txt is giving an error, and the rule is to stay out until it recovers."
    : `Pages weren't opened, because robots.txt asks tools like this one to stay out. Allow ${ROBOTS_TOKEN} there to get a full check.`;
