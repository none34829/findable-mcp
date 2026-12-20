# Evals

Two questions: does it find what's wrong, and does it complain about what isn't?

## Planted problems

`npm run evals` builds six small sites, checks them, and compares the findings with the answers in `truth/`. It takes about a second and needs no network.

| Site | What it's like |
| --- | --- |
| bakery | [The sample site](../examples/bakery). A template, several authors, lots of ordinary mistakes |
| app | A single page drawn by JavaScript |
| locked | robots.txt shuts Google out |
| outage | robots.txt answers with a server error |
| moved | Old addresses, redirects and oversized pages |
| guesthouse | Nothing wrong, but full of things that look wrong. Anything reported here is a false alarm |

| | Planted | Found | Missed | False alarms |
| --- | ---: | ---: | ---: | ---: |
| First run | 51 | 39 | 12 | 3 |
| Now | 51 | 41 | 10 | 0 |

[Results by site, with every miss](results/planted.md)

**How it's counted.** A problem is found when the right check names the right page. A finding on a page where nothing was planted is a false alarm.

**What the first run changed.** It missed a title left at the build tool's default and two pages with the same description. Twice it said a site had no sitemap when it hadn't been able to look, and once it took a noindex inside an unused template for a real one. Those five are fixed, and each has a test.

**What to keep in mind.** We made both the sites and the tool. The answers were committed before the first run and haven't changed since, but after that first run the sites stopped being a fair test of anything we fixed. Seven of the 51 are marked in advance as things no check looks for. Two checks are never exercised here, because these sites run on localhost without https and always load: `start-page` and `https`. Both have tests of their own.

### Reproduce both checks

After `npm ci` at the repository root, run these checks locally with Node.js 22.

```sh
npm run evals -- --check
npm test -- test/mcp.test.ts -t "checks a site and answers"
```

The first command calls the [audit engine directly](run.ts#L15-L22). It leaves the saved files intact and fails if the planted total changes, fewer issues are found or more false alarms appear. Compare the [individual misses](results/planted.md) as well. Two runs can have the same totals and miss different problems.

The second command tests the [MCP client and server](../test/mcp.test.ts#L67-L77) separately. A local client calls `check_site` for a five-page fixture. The test checks the structured page count and score, then looks for a report ID and a missing description in the text. The client supplies the tool name. An assistant choosing a tool and a private API enforcing account permissions each need their own tests.

## Against Lighthouse

`npm run evals:lighthouse` runs Findable and Google's Lighthouse on real public pages and compares the questions both answer. It needs Chrome and takes about ten minutes the first time.

| | |
| --- | ---: |
| Pages compared | 23 |
| Same answer | 117 of 118 |
| Findable's time for one page, middle case | 1.5 s |
| Slowest page | 12.0 s |

[Results by question](results/lighthouse.md)

- **The one difference.** Wikipedia's article on bread has 14 images with no `alt` attribute. On a phone, which is what Lighthouse imitates, they're all inside collapsed sections, and Lighthouse only checks what's visible. They're in the HTML, so Findable counts them.
- **One page wasn't compared.** lichess.org stopped Findable with a bot check, which it reported without giving a score.
- **The first time, it was 115 of 117.** The comparison showed us that we couldn't read pages that claim a character set called "unicode", so berkshirehathaway.com appeared to have no title. It also showed that a site asking for 4 seconds between requests took 29 seconds to check. Both are fixed.

Agreement mostly shows that the basics are read correctly. Lighthouse doesn't check robots.txt for AI crawlers, duplicate titles, wrong canonicals across pages or text that needs JavaScript.
