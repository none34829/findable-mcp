/**
 * robots.txt parser and matcher following RFC 9309: groups merge by agent, the
 * longest matching rule wins, Allow wins a tie, * and $ are supported.
 */
export interface RobotsRule {
  allow: boolean;
  path: string;
  line: number;
}

interface Group {
  agents: string[];
  rules: RobotsRule[];
  crawlDelay?: number;
}

export interface RobotsTxt {
  groups: Group[];
  sitemaps: string[];
}

export interface RobotsDecision {
  allowed: boolean;
  /** The rule that decided it, if any did. */
  rule?: RobotsRule;
  /** "*" when the bot isn't named and falls back to the general group. */
  matchedAgent?: string;
}

const MAX_BYTES = 500 * 1024;

export function parseRobots(text: string): RobotsTxt {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | undefined;
  let collectingAgents = false;

  const lines = text.slice(0, MAX_BYTES).replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  lines.forEach((raw, index) => {
    const line = raw.replace(/#.*$/, "").trim();
    const separator = line.indexOf(":");
    if (separator < 1) return;
    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (key === "sitemap") {
      if (value) sitemaps.push(value);
    } else if (key === "user-agent") {
      if (!collectingAgents || !current) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      collectingAgents = true;
    } else if (key === "allow" || key === "disallow") {
      collectingAgents = false;
      // An empty Disallow means "nothing is disallowed", so there is no rule to keep.
      if (current && value) current.rules.push({ allow: key === "allow", path: value, line: index + 1 });
    } else if (key === "crawl-delay") {
      collectingAgents = false;
      const seconds = Number.parseFloat(value);
      if (current && Number.isFinite(seconds) && seconds >= 0) current.crawlDelay = seconds;
    }
  });
  return { groups, sitemaps };
}

function groupsFor(robots: RobotsTxt, agent: string): { groups: Group[]; matchedAgent?: string } {
  const token = agent.toLowerCase();
  const named = robots.groups.filter((group) => group.agents.some((name) => agentToken(name) === token));
  if (named.length > 0) return { groups: named, matchedAgent: token };
  const general = robots.groups.filter((group) => group.agents.includes("*"));
  return general.length > 0 ? { groups: general, matchedAgent: "*" } : { groups: [] };
}

/** "Googlebot/2.1" in a robots file means googlebot. */
function agentToken(name: string): string {
  return /^[a-z_-]+/.exec(name)?.[0] ?? name;
}

export function decide(robots: RobotsTxt, agent: string, pathAndQuery: string): RobotsDecision {
  const { groups, matchedAgent } = groupsFor(robots, agent);
  if (pathAndQuery === "/robots.txt") return { allowed: true };
  const target = normalise(pathAndQuery);
  let best: RobotsRule | undefined;
  let bestLength = -1;
  for (const rule of groups.flatMap((group) => group.rules)) {
    const pattern = normalise(rule.path);
    if (!matches(pattern, target)) continue;
    if (pattern.length > bestLength || (pattern.length === bestLength && rule.allow)) {
      best = rule;
      bestLength = pattern.length;
    }
  }
  return { allowed: best?.allow ?? true, ...(best && { rule: best }), ...(matchedAgent && { matchedAgent }) };
}

export function crawlDelay(robots: RobotsTxt, agent: string): number | undefined {
  return groupsFor(robots, agent).groups.find((group) => group.crawlDelay !== undefined)?.crawlDelay;
}

/** Makes /caf%C3%A9 and /café compare equal without decoding %2F into a slash. */
function normalise(path: string): string {
  return path
    .replace(/[^\x21-\x7e]/gu, (character) => encodeURIComponent(character))
    .replace(/%[0-9a-f]{2}/gi, (escape) => {
      const character = String.fromCharCode(Number.parseInt(escape.slice(1), 16));
      return /[A-Za-z0-9._~-]/.test(character) ? character : escape.toUpperCase();
    });
}

/**
 * Linear-time wildcard match. Not a RegExp on purpose: the pattern comes from
 * a stranger's server, and "/*a*a*a*a*b" must not be able to hang us.
 */
function matches(pattern: string, target: string): boolean {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  const first = parts[0] ?? "";
  if (!target.startsWith(first)) return false;
  let position = first.length;
  for (let index = 1; index < parts.length; index += 1) {
    const part = parts[index] ?? "";
    if (anchored && index === parts.length - 1) {
      return target.length - part.length >= position && target.endsWith(part);
    }
    const found = target.indexOf(part, position);
    if (found === -1) return false;
    position = found + part.length;
  }
  return !anchored || position === target.length;
}

export interface CrawlerInfo {
  token: string;
  owner: string;
  /** search: builds the index answers are quoted from. fetch: opens a page when a user asks. training: collects text for models. */
  role: "search" | "fetch" | "training";
  product: string;
}

/** Names taken from each company's own crawler page. Links are in docs/checks.md. */
export const AI_CRAWLERS: readonly CrawlerInfo[] = [
  { token: "OAI-SearchBot", owner: "OpenAI", role: "search", product: "ChatGPT search" },
  { token: "Claude-SearchBot", owner: "Anthropic", role: "search", product: "Claude search" },
  { token: "PerplexityBot", owner: "Perplexity", role: "search", product: "Perplexity" },
  { token: "ChatGPT-User", owner: "OpenAI", role: "fetch", product: "ChatGPT opening a link" },
  { token: "Claude-User", owner: "Anthropic", role: "fetch", product: "Claude opening a link" },
  { token: "Perplexity-User", owner: "Perplexity", role: "fetch", product: "Perplexity opening a link" },
  { token: "GPTBot", owner: "OpenAI", role: "training", product: "OpenAI model training" },
  { token: "ClaudeBot", owner: "Anthropic", role: "training", product: "Anthropic model training" },
  { token: "Google-Extended", owner: "Google", role: "training", product: "Gemini training and grounding" },
  { token: "CCBot", owner: "Common Crawl", role: "training", product: "Common Crawl's open dataset" },
];

export const SEARCH_ENGINES = [
  { token: "Googlebot", product: "Google Search, including AI Overviews" },
  { token: "Bingbot", product: "Bing, including Copilot answers" },
] as const;
