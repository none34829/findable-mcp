# The skill on a site with planted problems

A recorded run from 17 December 2026. A fresh Claude Code session (Sonnet 5.5) got a copy of [the sample bakery site](../examples/bakery), the plugin, and no hint that the problems were planted. This was the whole prompt:

> People tell me ChatGPT never mentions our bakery, and our wedding cakes page isn't on Google at all. This folder is our website. Please find out what's wrong and fix it. To save you asking: yes, we want the search bots let in and the wedding page public. Keep blocking the ones that only collect training data.

It took 52 seconds. Afterwards we ran the check again ourselves, on the site before and after:

```
Score: 76/100 before, 90/100 after
16 fixed, 4 left, 0 new
```

| Severity | Problem | Now |
| --- | --- | --- |
| high | 1 page tells search engines not to list it | fixed |
| high | robots.txt blocks OAI-SearchBot, PerplexityBot | fixed |
| high | 2 different pages name the same page as their original | fixed |
| high | 1 page has no title | fixed |
| high | 1 page still has a placeholder title | fixed |
| high | Structured data on 1 page is broken, so it's ignored | fixed |
| medium | 2 sitemap addresses don't load directly | fixed |
| medium | 2 pages share a title with another page | fixed |
| medium | 3 pages have no description | fixed |
| medium | 1 page has no main heading | fixed |
| medium | 2 of 6 images have no alt attribute | fixed |
| medium | 1 page isn't set up for phone screens | fixed |
| low | 1 page has no canonical tag | fixed |
| low | 1 title is likely to be cut off | fixed |
| low | 2 pages share a description with another page | fixed |
| low | 1 page doesn't say which language it's in | fixed |
| high | 2 internal links lead nowhere | still there |
| medium | Structured data is missing fields Google requires (Event) | still there |
| medium | 9 pages won't show a proper preview when shared | still there |
| medium | The preview image doesn't load | still there |

## What it left, and why

It asked instead of inventing: should the missing allergen and sourdough pages be written or unlinked, where is the class held, and can it have a picture for link previews. GPTBot stayed blocked, as the prompt asked.

## What the checker couldn't see

The sample site has six problems of that kind. Because the skill tells Claude to look for them while it's in the files, it caught five: a noindex added by a script, a page nothing links to, opening hours that were only in a picture, a description that belonged to a dentist, and a picture that doesn't load. It missed a dead link to another site.

## What went wrong in the run before

In an earlier run, Claude started the site's server itself and then tried to stop it with a command aimed at every program of that type. That could have closed somebody's other work. So the checker now starts and stops the site itself with `--start`, and stops only what it started. The skill also says never to stop programs by name.

One run is an example, not a measurement. Another run will differ in the details. After this one we reworded how the skill reports at the end, because the answer left out the table above. We haven't recorded a run with the new wording.
