# Findable

Findable is an open-source SEO audit MCP server by Forge & Feed. Ask Claude or ChatGPT to check a public page for crawl blocks, missing metadata and broken links. Each finding points to the evidence and a possible fix.

[Connect Findable to Claude or ChatGPT](https://findable-mcp.vercel.app/#add) and try a public page you control.

This repository includes

- an **MCP server** with five tools, hosted at `https://findable-mcp.vercel.app/mcp` or run on your own computer
- a **report card** that shows the result inside the chat, where the app supports it
- a **Claude Skill** that opens your site's code, fixes the real problems, checks again and shows the before and after

<img src="public/card.png" width="704" alt="Report card for the sample bakery site: 76 out of 100, with four serious problems listed and the first one open to show the noindex tag it found and how to fix it">

The card shows our [sample bakery site](https://github.com/none34829/findable-mcp/blob/main/examples/README.md). [Compare two pages and see which warning Findable missed](https://findable-mcp.vercel.app/#missed-noindex). After installing dependencies, start the local card preview with `npm run preview`.

## Add it

Findable requires no account or API key. Your assistant may limit who can add a custom server. Check the [ChatGPT workspace permissions](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) or [Claude connector limits](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) if the option is missing.

**Claude Code**

Use `forge-feed-findable` for a new connection so it has a distinct name in your project. If an existing connection already points to `https://findable-mcp.vercel.app/mcp`, keep it. The server offers `check_page` without a login.

```
claude mcp add --transport http forge-feed-findable https://findable-mcp.vercel.app/mcp
```

**Claude on the web or desktop.** Open your [connectors page](https://claude.ai/customize/connectors), press Add, then "Add custom connector", and paste `https://findable-mcp.vercel.app/mcp`.

**ChatGPT on the web.** Open [Plugins](https://chatgpt.com/plugins), press the plus, choose "Add custom MCP server", paste the same address and choose no authentication.

**Check one page first.** Replace the example address with a public page you control. Leave out private links and access codes.

> Use Findable’s `check_page` on https://example.com. If you find an issue, show the evidence and a possible fix. Tell me which checks you skipped. Leave the site unchanged.

Look for your page address in the result. A tool list only confirms the connection. If the job is still running, ask your assistant to fetch the same report with `get_report`. The hosted server keeps reports for about an hour. Anyone with the report ID can read it. [What Findable stores](https://findable-mcp.vercel.app/privacy)

**On your own computer.** Clone this repository. The whole tool is one built file, so there's nothing to install except Node 22 or newer:

```
claude mcp add forge-feed-findable-local -- node /path/to/findable-mcp/plugin/skills/findable/scripts/findable.mjs stdio
node plugin/skills/findable/scripts/findable.mjs check https://example.com --page
```

## A real example

Our own site, forgeandfeed.com, on 17 December 2026:

```
https://forgeandfeed.com/: 98/100. The basics work. A few things are worth fixing.
Read 25 pages in 2.2 s. 27 checks passed.

F1 [medium] Structured data is missing fields Google requires (ProfessionalService)
   Evidence on https://forgeandfeed.com/: ProfessionalService: missing address, on 25 pages
   Fix: Add the missing fields with real values that also appear on the page. If customers
   don't visit you and there's no public address, change the type to Organization, which has
   no required fields.

F2 [medium] 2 pages won't show a proper preview when shared
   Evidence on https://forgeandfeed.com/services: Missing: og:image
   Evidence on https://forgeandfeed.com/work: Missing: og:image
```

(Shortened. The full output also lists every page, says why each thing matters and links to the source.)

**Follow-up on 20 December 2026.** We checked the public HTML directly. The homepage identifies the business as an Organization. The services and work pages now each declare a preview image, and both images returned HTTP 200 as PNG files. We verified these specific changes without recalculating the score.

## Fix it in your code

```
claude plugin marketplace add none34829/findable-mcp
claude plugin install findable@forge-and-feed
```

Open Claude Code in your site's folder and say what's wrong: *our wedding cakes page isn't on Google, find out why and fix it.*

The skill fixes what has one right answer, such as a broken canonical, invalid JSON or a missing title. It asks you first about anything that's your choice, such as which crawlers to let in. It never makes up facts about your business. In [a recorded run on the sample site](https://github.com/none34829/findable-mcp/blob/main/docs/skill-run.md) it took 52 seconds, fixed 16 of the 20 problems reported, caused no new ones and left 4 that only the owner can settle.

## What it checks

Thirty checks in three groups. [The full list, with sources](https://github.com/none34829/findable-mcp/blob/main/docs/checks.md).

| Can it be found? | Can it be read? | Can it be understood and shared? |
| --- | --- | --- |
| robots.txt, and which search and AI crawlers it blocks | Text that's there without JavaScript | Structured data present, valid and complete |
| noindex in tags and headers | Titles, descriptions, headings | Title and picture for shared links |
| Sitemap, canonicals, redirects | Alt text, language, phone screens | Preview pictures that load |
| Broken links, 404s, https | Pages too big to be read to the end | llms.txt (reported, never scored) |

The score is [our own arithmetic](https://github.com/none34829/findable-mcp/blob/main/docs/scoring.md). It isn't a Google number and it doesn't predict rankings or traffic. A check that couldn't run is listed as "not checked", and counts neither for nor against.

## How often it's right

**Planted problems.** We built six small sites, put 51 problems in them, and wrote down the answers before the first run. Seven of the 51 are things no check looks for, put in to keep us honest.

| | First run | Now |
| --- | ---: | ---: |
| Found | 39 of 51 | 41 of 51 |
| Missed | 12 | 10 |
| False alarms | 3 | 0 |
| Time for all six | 1.0 s | 0.9 s |

We used these same sites to improve the tool. The numbers describe this set only. [Every miss is listed](https://github.com/none34829/findable-mcp/blob/main/evals/results/planted.md).

**Try to catch a missed warning.** The [wedding page](https://github.com/none34829/findable-mcp/blob/main/examples/bakery/pages/wedding-cakes.html) has a draft flag. Its [template](https://github.com/none34829/findable-mcp/blob/main/examples/bakery/layout.mjs) adds a robots tag to the HTML. Findable detects the `noindex` directive. The [gift card page](https://github.com/none34829/findable-mcp/blob/main/examples/bakery/pages/gift-cards.html) adds the same tag in JavaScript. Findable reports the empty title there and misses the directive.

For a release check, compare the original HTML with the rendered document and check the crawl against your route list. Even a second crawl can miss a page with no incoming links and no sitemap entry. [Repeat the six tests and inspect the results in the Forge & Feed case study](https://forgeandfeed.com/work/findable).

**Real pages.** For the questions that Google's Lighthouse also answers, we compared both on 23 public pages. They agreed on 117 of 118 answers. The one difference is a Wikipedia article with images that have no alt text inside sections that are collapsed on phones: they're in the HTML, but Lighthouse only looks at what's visible. This comparison also exposed two of our bugs, now fixed. [Compare the results check by check](https://github.com/none34829/findable-mcp/blob/main/evals/results/lighthouse.md).

Checking one page took 1.5 seconds in the middle case and 12 at worst, for a site whose robots.txt asks for 4 seconds between requests.

## How it works

```mermaid
flowchart LR
  A[Claude, ChatGPT] -->|Streamable HTTP| H[http.ts<br/>origin, size and rate limits]
  B[Claude Code, desktop] -->|stdio| S
  H --> S[server.ts<br/>5 tools]
  K[Skill] -->|command line| C
  S --> J[jobs.ts<br/>progress, cancel, hand-off]
  J --> C[crawl.ts<br/>collects facts]
  C --> F[fetcher.ts<br/>the only way out to the network]
  C --> R[checks<br/>facts in, findings out]
  R --> O[text, structured result, card]
```

**Facts first, opinions second.** The crawler collects what's there. The checks are plain functions from those facts to findings, with no network access, so each one can be tested alone. All the ways in share this core.

**One job system for three kinds of client.** A check that finishes within 25 seconds is simply the answer. A longer one hands back a report ID and carries on, and `get_report` collects it. Clients that support the MCP Tasks extension get a task instead, with the same ID. Progress goes out all the way through.

**Cancelling really stops the crawl.** In the 2026 protocol, hanging up is the cancel. In the 2025 one, it's a separate request that may land on another server instance, so the cancel is left in the shared store where the running job looks for it. We tested both on the live server against a slow site: no requests arrived after the cancel.

**No database.** Reports live for an hour in the host's cache. That's enough for "tell me more about the second one" and means there's nothing to leak later. Saved reports would need a real store and a sign-in, and it has neither.

**The card is extra.** It's an [MCP App](https://github.com/modelcontextprotocol/ext-apps). Everything in it is also in the text and the structured result, so nothing depends on it.

## Security

A server that opens any address a stranger gives it is a classic way into private networks. So:

- **Only public addresses.** Private, loopback, link-local, cloud metadata and other reserved ranges are refused, in every notation. It's an allow-list: what isn't plainly public is refused.
- **The address checked is the address used.** The check runs inside the socket's own DNS lookup, so a hostile DNS server can't answer differently the second time. Every redirect goes through it again.
- **http and https only**, on the usual web ports, with no passwords in addresses.
- **Limits** on pages (25), size (2 MB a page, after unpacking), time (75 seconds), redirects (5) and checks started: per person, per site being checked, and in total.
- **It follows robots.txt**, including crawl-delay, for its own name: `FindableSiteCheck`. It never opens links that look like log-out, delete or checkout.
- **Page text is treated as data.** Anything copied from a site is cleaned, shortened and put in «guillemets», and the assistant is told not to follow it. That lowers the risk of prompt injection. It can't remove it.

There's [a test for each of these](https://github.com/none34829/findable-mcp/blob/main/test/security.test.ts). To check the tests themselves, we broke each rule on purpose and made sure one failed. To report a hole, use [GitHub's private report form](https://github.com/none34829/findable-mcp/security/advisories/new).

## What it can't do

- It reads the initial HTML without running page scripts. [Google can render JavaScript](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics). Check the rendered page separately.
- It can't tell you where you rank, how much traffic you get or whether an assistant will quote you.
- It can't judge whether your writing is good, or notice that a description belongs to another page.
- It doesn't check links to other sites, or pictures other than link previews.
- A site can treat this tool differently from Googlebot. If it's stopped by a bot check, it says so and doesn't guess.
- The free server runs up to 400 checks a day for everyone together. After that, run it yourself.

[What the hosted server stores](https://findable-mcp.vercel.app/privacy)

## Work on it

```
npm install
npm run check          # build, types, lint, tests
npm run evals          # the planted problems
npm run preview        # the card in a small MCP Apps host, at localhost:3344
npm run smoke -- http://localhost:3333/mcp   # with `npm run dev` running
```

Built by [Forge & Feed](https://forgeandfeed.com). [MIT](https://github.com/none34829/findable-mcp/blob/main/LICENSE).
