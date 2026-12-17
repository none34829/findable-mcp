import { load, type CheerioAPI } from "cheerio";

export interface PageImage {
  src: string;
  hasAlt: boolean;
}

export interface JsonLdBlock {
  raw: string;
  /** Present when the block can't be used at all. */
  error?: string;
  nodes: Record<string, unknown>[];
}

export interface PageFacts {
  url: string;
  status: number;
  title: string | null;
  titleCount: number;
  description: string | null;
  h1s: string[];
  canonicals: string[];
  robotsMeta: { name: string; content: string }[];
  xRobotsTag: string | null;
  lang: string | null;
  hasViewport: boolean;
  images: PageImage[];
  jsonLd: JsonLdBlock[];
  hasMicrodata: boolean;
  openGraph: Record<string, string>;
  links: { href: string; text: string }[];
  words: number;
  scriptCount: number;
  emptyMount: string | null;
  noscript: string | null;
  truncated: boolean;
}

const MOUNT_POINTS = ["#root", "#app", "#__next", "#__nuxt", "#svelte", "#___gatsby", "#q-app", "app-root", "[data-reactroot]", "[ng-app]", "[ng-version]"];

/** Reads facts out of the HTML as it arrived. No scripts are run. */
export function readPage(html: string, url: string, meta: { status: number; xRobotsTag?: string | undefined; truncated: boolean }): PageFacts {
  // parse5, the HTML standard's own algorithm: a stray tag in <head> moves the
  // rest of the head into the body here exactly as it does in a browser.
  const $ = load(html);
  // What's inside <template> isn't part of the page until a script uses it.
  $("template").remove();
  // <title> inside an inline SVG is a label for a drawing, not the page title.
  const titles = $("title").filter((_, element) => $(element).closest("svg").length === 0);
  const base = resolve($("base[href]").first().attr("href") ?? "", url) ?? url;

  const openGraph: Record<string, string> = {};
  $("meta[property], meta[name]").each((_, element) => {
    const key = ($(element).attr("property") ?? $(element).attr("name") ?? "").trim().toLowerCase();
    if (!/^(og|twitter):/.test(key) || key in openGraph) return;
    openGraph[key] = ($(element).attr("content") ?? "").trim();
  });

  const links: PageFacts["links"] = [];
  $("a[href], area[href]").each((_, element) => {
    const href = resolve($(element).attr("href") ?? "", base);
    if (href) links.push({ href, text: $(element).text().replace(/\s+/g, " ").trim().slice(0, 80) });
  });

  const images: PageImage[] = [];
  $("img").each((_, element) => {
    const image = $(element);
    const hidden = image.attr("aria-hidden") === "true" || ["presentation", "none"].includes(image.attr("role") ?? "");
    const pixel = image.attr("width") === "1" && image.attr("height") === "1";
    if (hidden || pixel || image.closest("noscript").length > 0) return;
    const labelled = Boolean(image.attr("aria-label")?.trim() || image.attr("aria-labelledby")?.trim());
    // alt="" is correct for decoration, so only a missing attribute counts.
    images.push({ src: image.attr("src") ?? image.attr("data-src") ?? "", hasAlt: image.attr("alt") !== undefined || labelled });
  });

  const jsonLd: JsonLdBlock[] = [];
  $('script[type="application/ld+json" i]').each((_, element) => {
    jsonLd.push(parseJsonLd($(element).text()));
  });

  return {
    url,
    status: meta.status,
    title: titles.length > 0 ? titles.first().text().replace(/\s+/g, " ").trim() : null,
    titleCount: titles.length,
    description: attribute($, 'meta[name="description" i]', "content"),
    h1s: $("h1").map((_, element) => headingText($, element)).get(),
    canonicals: $('link[rel~="canonical" i]').map((_, element) => ($(element).attr("href") ?? "").trim()).get(),
    robotsMeta: $("meta[name]")
      .filter((_, element) => ["robots", "googlebot", "bingbot"].includes(($(element).attr("name") ?? "").trim().toLowerCase()))
      .map((_, element) => ({ name: ($(element).attr("name") ?? "").trim().toLowerCase(), content: ($(element).attr("content") ?? "").trim() }))
      .get(),
    xRobotsTag: meta.xRobotsTag ?? null,
    lang: $("html").attr("lang")?.trim() || null,
    hasViewport: $('meta[name="viewport" i]').length > 0,
    images,
    jsonLd,
    hasMicrodata: $("[itemscope][itemtype]").length > 0,
    openGraph,
    links,
    scriptCount: $("script[src], script:not([type]), script[type='module'], script[type='text/javascript']").length,
    emptyMount: findEmptyMount($),
    noscript: noscriptText($),
    words: countVisibleWords($),
    truncated: meta.truncated,
  };
}

function resolve(href: string, base: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || /^(mailto|tel|sms|javascript|data|blob|about):/i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function attribute($: CheerioAPI, selector: string, name: string): string | null {
  const value = $(selector).first().attr(name);
  return value === undefined ? null : value.replace(/\s+/g, " ").trim();
}

/** A logo image with alt text is a legitimate heading, so its alt counts as the words. */
function headingText($: CheerioAPI, element: Parameters<CheerioAPI>[0]): string {
  const heading = $(element);
  const text = heading.text().replace(/\s+/g, " ").trim();
  return text || (heading.find("img[alt]").first().attr("alt") ?? heading.attr("aria-label") ?? "").trim();
}

function findEmptyMount($: CheerioAPI): string | null {
  for (const selector of MOUNT_POINTS) {
    const element = $(selector).first();
    if (element.length === 0) continue;
    const copy = element.clone();
    copy.find("script, style, noscript, template, svg").remove();
    if (copy.text().trim().split(/\s+/).filter(Boolean).length < 5) return selector;
  }
  return null;
}

function noscriptText($: CheerioAPI): string | null {
  // parse5 keeps <noscript> in the head as markup and in the body as markup too
  // (scripting is off), so .text() is what a reader without JavaScript sees.
  const text = $("body noscript").text().replace(/\s+/g, " ").trim();
  return /javascript/i.test(text) ? text.slice(0, 200) : null;
}

function countVisibleWords($: CheerioAPI): number {
  const body = $("body").clone();
  body.find("script, style, noscript, template, svg, iframe, [hidden]").remove();
  const text = body.text();
  const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
  let words = 0;
  for (const segment of segmenter.segment(text.slice(0, 200_000))) if (segment.isWordLike) words += 1;
  return words;
}

function parseJsonLd(raw: string): JsonLdBlock {
  const text = raw.trim().replace(/^<!--/, "").replace(/-->$/, "").trim();
  if (!text) return { raw, error: "The block is empty.", nodes: [] };
  try {
    const value: unknown = JSON.parse(text);
    const top = (Array.isArray(value) ? value : [value]) as (Record<string, unknown> | null)[];
    if (!top.every((node) => /schema\.org/i.test(JSON.stringify(node?.["@context"] ?? "")))) {
      return { raw, error: 'It has no "@context": "https://schema.org", so nothing can tell what the fields mean.', nodes: [] };
    }
    return { raw, nodes: flattenNodes(value) };
  } catch (error) {
    return { raw, error: error instanceof Error ? error.message : "Invalid JSON", nodes: [] };
  }
}

function flattenNodes(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(flattenNodes);
  if (typeof value !== "object" || value === null) return [];
  const node = value as Record<string, unknown>;
  const graph = "@graph" in node ? flattenNodes(node["@graph"]) : [];
  return "@type" in node ? [node, ...graph] : graph.length > 0 ? graph : "@graph" in node ? [] : [node];
}

/** noindex and none both keep a page out. Bot-specific values count for that bot only. */
export function noindexSource(page: Pick<PageFacts, "robotsMeta" | "xRobotsTag">): string | null {
  for (const { name, content } of page.robotsMeta) {
    if (/(^|[\s,])(noindex|none)([\s,]|$)/i.test(content)) return `<meta name="${name}" content="${content}">`;
  }
  // A bot's name applies to every rule after it, so in "otherbot: nofollow,
  // noindex" the noindex isn't about search. max-snippet and the like also use a colon.
  let bot = "";
  for (const part of (page.xRobotsTag ?? "").split(",")) {
    const [, name, value = ""] = /^\s*(?:([a-z][\w-]*)\s*:(?!\s*-?\d))?\s*(.*?)\s*$/i.exec(part) ?? [];
    if (name && !/^(max-|unavailable_after)/i.test(name)) bot = name;
    if (/^(noindex|none)$/i.test(value) && (!bot || /^(googlebot|bingbot)$/i.test(bot))) return `X-Robots-Tag: ${page.xRobotsTag}`;
  }
  return null;
}
