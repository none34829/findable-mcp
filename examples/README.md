# The sample site

`bakery` is a small website with ordinary mistakes put in on purpose: a page hidden from Google, AI search blocked in robots.txt, broken structured data, links to pages that are gone. The bakery isn't real.

The answers are in [evals/truth/bakery.json](../evals/truth/bakery.json). They're kept out of the site's own folder so that Claude can't read them while it's fixing the site.

```
node plugin/skills/findable/scripts/findable.mjs check http://localhost:4173 --start "npm --prefix examples/bakery start"
```

To try the skill, copy the folder somewhere else first and open Claude Code in the copy. [A recorded run](../docs/skill-run.md)
