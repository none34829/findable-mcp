# What it checks, and why

Thirty checks. The ID is what you see in the structured result. The points are explained in [scoring.md](scoring.md).

## Can it be found?

| ID | Passes when | Points |
| --- | --- | ---: |
| `start-page` | The page loads for a tool that says who it is | 20 |
| `robots-readable` | robots.txt can be read, or is cleanly absent. [Google treats a server error as "stay out"](https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt) | 10 |
| `search-robots` | robots.txt lets Googlebot and Bingbot in | 20 |
| `ai-robots` | robots.txt lets AI search crawlers in (see below) | 10 |
| `noindex` | No page asks to be [left out of search](https://developers.google.com/search/docs/crawling-indexing/block-indexing), in a tag or a header | 20 |
| `sitemap` | There's a [sitemap](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap) and it can be read | 5 |
| `sitemap-urls` | A sample of up to 10 sitemap addresses load directly | 5 |
| `canonical` | [Canonical tags](https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls) point to a page that works, and different pages don't all name the same one | 10 |
| `canonical-present` | Pages have a canonical tag | 2 |
| `broken-links` | Internal links work. Up to 40 are opened, the most repeated first | 10 |
| `missing-pages` | An address that doesn't exist answers 404, not "200 OK" | 5 |
| `https` | Visitors who type http end up on https | 5 |
| `redirects` | The address loads without a [chain of redirects](https://developers.google.com/search/docs/crawling-indexing/301-redirects) | 2 |

## Can it be read?

| ID | Passes when | Points |
| --- | --- | ---: |
| `server-text` | The words are in the HTML the server sends. Google [runs JavaScript](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics). [The main AI crawlers don't](https://vercel.com/blog/the-rise-of-the-ai-crawler) | 20 |
| `title` | Every page has a real [title](https://developers.google.com/search/docs/appearance/title-link), not a template's placeholder | 10 |
| `title-unique` | No two pages share a title | 5 |
| `title-length` | Titles are short enough to show in full | 2 |
| `description` | Every page has a [description](https://developers.google.com/search/docs/appearance/snippet) | 5 |
| `description-unique` | No two pages share a description | 2 |
| `main-heading` | Every page has a main heading | 5 |
| `image-alt` | Images have [alt text](https://developers.google.com/search/docs/appearance/google-images), or an empty `alt` for decoration | 5 |
| `viewport` | Pages are [set up for phones](https://developers.google.com/search/docs/crawling-indexing/mobile/mobile-sites-mobile-first-indexing) | 5 |
| `language` | Pages say [which language they're in](https://www.w3.org/WAI/WCAG22/Understanding/language-of-page.html) | 2 |
| `page-size` | Pages are small enough to be read to the end. [Googlebot reads the first 2 MB](https://developers.google.com/search/docs/crawling-indexing/googlebot) | 5 |

## Can it be understood and shared?

| ID | Passes when | Points |
| --- | --- | ---: |
| `structured-data` | The first page describes the business in [structured data](https://developers.google.com/search/docs/appearance/structured-data/intro-structured-data) | 5 |
| `structured-data-valid` | The structured data can be parsed | 10 |
| `structured-data-complete` | It has the fields Google requires for that type | 5 |
| `share-preview` | Shared links show a [title and a picture](https://ogp.me/) | 5 |
| `preview-image` | The preview pictures load | 5 |
| `llms-txt` | There's an [llms.txt](https://llmstxt.org/). Reported, never scored: [Google says Search ignores it](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) | 0 |

## The crawlers it looks for

Blocking a crawler that collects training data is a fair choice, and doesn't remove a site from AI answers. Blocking one that searches does. So only the first group counts as a problem. The rest are listed in the report.

| Job | Names in robots.txt |
| --- | --- |
| Search, used to find sources for answers | OAI-SearchBot, Claude-SearchBot, PerplexityBot |
| Opening a link because a person asked | ChatGPT-User, Claude-User, Perplexity-User |
| Training | GPTBot, ClaudeBot, Google-Extended, CCBot |

From the owners' own pages: [OpenAI](https://developers.openai.com/api/docs/bots), [Anthropic](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler), [Perplexity](https://docs.perplexity.ai/guides/bots), [Google](https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers). Google's AI Overviews use Googlebot, so there's no separate name for them.
