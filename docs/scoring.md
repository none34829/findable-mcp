# Scoring

The score says how much of what Findable checks is in order. We made it up. Google has no such number, and a higher score is no promise of better rankings.

## The sum

Each check is worth a fixed number of points. The score is points earned divided by points available, times 100, rounded down. So 100 means every check that ran passed.

- **Part of a site can fail.** If one page in ten has no title, that check loses a tenth of its points.
- **Checks that couldn't run don't count**, for or against. They're listed as "not checked" with the reason.
- **Blockers cap the score at 35.** If the first page can't be loaded, robots.txt shuts Google out, the first page says noindex, or its words only appear after JavaScript runs, the rest hardly matters. Without the cap such a site could still score 80.
- **No pages read, no score.** If the first page can't be read there's nothing to score.

## The points

| Points | What it means | Checks |
| ---: | --- | --- |
| 20 | Can keep a page out altogether | Page loads, search engines allowed, no noindex, text without JavaScript |
| 10 | Hurts every page it touches | robots.txt readable, AI search allowed, canonicals right, links work, titles, structured data valid |
| 5 | Worth fixing | Sitemap, https, 404s, descriptions, headings, alt text, phone screens, page size, structured data present and complete, link previews |
| 2 | Tidy up | Title length, duplicate descriptions, canonical present, language, redirect chains |
| 0 | Reported only | llms.txt |

The points are our judgement, based on what the sources in [checks.md](checks.md) say each thing does. The exact number for each check is there too. If you disagree, they're one line each in `src/core/checks`.

## Severity is separate

Findings are sorted by severity: blocker, high, medium, low, info. Severity says what to fix first. Points say how much of the site is affected. One noindexed page out of fifty hardly moves the score, but it's still high on the list.

## Comparing two sites

`compare_sites` runs the same checks with the same page limit on both. The scores can be compared only for what was checked. It doesn't say which site ranks higher.
