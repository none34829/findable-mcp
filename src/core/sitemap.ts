import zlib from "node:zlib";
import { load } from "cheerio";

export interface ParsedSitemap {
  kind: "urlset" | "index" | "invalid";
  urls: string[];
  problem?: string;
}

/** Accepts XML, gzipped XML and the plain text form. */
export function parseSitemap(body: Buffer, contentType: string): ParsedSitemap {
  let data = body;
  if (data[0] === 0x1f && data[1] === 0x8b) {
    try {
      data = zlib.gunzipSync(data, { maxOutputLength: 5_000_000 });
    } catch {
      return { kind: "invalid", urls: [], problem: "It's gzipped, but it didn't unpack." };
    }
  }
  const text = data.toString("utf8").replace(/^\uFEFF/, "").trim();
  if (!text) return { kind: "invalid", urls: [], problem: "The file is empty." };
  if (/^<!doctype html|^<html/i.test(text)) {
    return { kind: "invalid", urls: [], problem: "The address returns an HTML page, not a sitemap." };
  }
  if (!text.startsWith("<")) {
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (/text\/plain/i.test(contentType) && lines.every((line) => /^https?:\/\//i.test(line))) return { kind: "urlset", urls: lines };
    return { kind: "invalid", urls: [], problem: "The file isn't XML." };
  }
  const $ = load(text, { xml: true });
  const read = (selector: string) => $(selector).map((_, element) => $(element).children("loc").first().text().trim()).get().filter(Boolean);
  if ($("sitemapindex").length > 0) return { kind: "index", urls: read("sitemapindex > sitemap") };
  if ($("urlset").length > 0) {
    const urls = read("urlset > url");
    return urls.length > 0 ? { kind: "urlset", urls } : { kind: "invalid", urls, problem: "The sitemap lists no pages." };
  }
  return { kind: "invalid", urls: [], problem: "The XML has no <urlset> or <sitemapindex>." };
}
