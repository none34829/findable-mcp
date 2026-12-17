import type { SiteFacts } from "../crawl.js";
import type { PageFacts } from "../page.js";
import { fail, measured, pass, plural, quoted, skip, unread, type Check, type Outcome } from "./types.js";

/** Once inside, is there something to read, and does each page say what it is? */

const DOCS = {
  javascript: "https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics",
  title: "https://developers.google.com/search/docs/appearance/title-link",
  snippet: "https://developers.google.com/search/docs/appearance/snippet",
  images: "https://developers.google.com/search/docs/appearance/google-images",
  mobile: "https://developers.google.com/search/docs/crawling-indexing/mobile/mobile-sites-mobile-first-indexing",
  size: "https://developers.google.com/search/docs/crawling-indexing/googlebot",
  lang: "https://www.w3.org/WAI/WCAG22/Understanding/language-of-page.html",
  headings: "https://developers.google.com/search/docs/fundamentals/seo-starter-guide",
} as const;

/** Below this many words, an app shell has nothing for a reader without JavaScript. */
const EMPTY_PAGE_WORDS = 50;
/** Titles that ship with a framework or a template and were never changed. */
const PLACEHOLDER_TITLE = /^(home ?page|home|index|untitled( document| page)?|document|new page|my (site|website|blog|app)|(vite|react|next|nuxt|svelte|angular|astro)( ?[.+]? ?(js|ts|react|vue|svelte|kit))*( ?app| project)?|create next app|just another wordpress site|coming soon|test)$/i;

/** Runs one yes/no question on every page and turns the failures into one finding. */
function perPage(site: SiteFacts, isBad: (page: PageFacts) => boolean, describe: (bad: PageFacts[]) => Extract<Outcome, { kind: "fail" }>["findings"][number]): Outcome {
  const missing = unread(site);
  if (missing) return missing;
  const bad = site.pages.filter(isBad);
  return bad.length === 0 ? pass : fail(bad.length / site.pages.length, describe(bad));
}

const urls = (pages: PageFacts[]) => pages.map(({ url }) => url);

const isShell = (page: PageFacts) => page.words < EMPTY_PAGE_WORDS && page.scriptCount > 0 && (page.emptyMount !== null || page.noscript !== null);

const serverText: Check = {
  id: "server-text",
  category: "read",
  weight: 20,
  title: "The words are in the HTML, without running JavaScript",
  run: (site) =>
    perPage(site, isShell, (bad) => {
      const example = bad[0] as PageFacts;
      const evidence = [measured("Readable words in the HTML", String(example.words), example.url)];
      if (example.emptyMount) evidence.push(quoted("Empty container waiting for JavaScript", example.emptyMount, example.url));
      if (example.noscript) evidence.push(quoted("Message shown without JavaScript", example.noscript, example.url));
      return {
        severity: bad.includes(site.pages[0] as PageFacts) ? "blocker" : "high",
        title: `${bad.length === site.pages.length ? "The site's" : plural(bad.length, "page's", "pages'")} text only appears after JavaScript runs`,
        pages: urls(bad),
        evidence,
        why: "Google can run JavaScript, but as a separate, later step. A Vercel and MERJ study found that OpenAI's, Anthropic's and Perplexity's crawlers don't run it at all, so to them this page is blank.",
        fix: "Send the text in the first HTML response: use server rendering or static generation (Next.js, Nuxt, Astro and SvelteKit do it by default), or add a prerender step to the build. To confirm, open View Source and look for your own sentences.",
        learnMore: DOCS.javascript,
      };
    }),
};

const title: Check = {
  id: "title",
  category: "read",
  weight: 10,
  title: "Every page has a real title",
  run(site) {
    const missing = unread(site);
    if (missing) return missing;
    const absent = site.pages.filter((page) => !page.title);
    const weak = site.pages.filter((page) => page.title && PLACEHOLDER_TITLE.test(page.title));
    if (absent.length + weak.length === 0) return pass;
    const hint = (page: PageFacts) => (page.h1s[0] ? quoted("The page's own heading, a good starting point", page.h1s[0], page.url) : null);
    return fail(
      (absent.length + weak.length) / site.pages.length,
      ...(absent[0]
        ? [
            {
              severity: "high" as const,
              title: `${plural(absent.length, "page has", "pages have")} no title`,
              pages: urls(absent),
              evidence: [measured("<title>", absent[0].titleCount === 0 ? "missing" : "present but empty", absent[0].url), hint(absent[0])].filter((item) => item !== null),
              why: "The title is the blue link in search results and the name AI assistants give a source. Without one, Google makes something up from the page.",
              fix: "Add a <title> inside <head> that names the page and the business, in the words a customer would search for.",
              learnMore: DOCS.title,
            },
          ]
        : []),
      ...(weak[0]
        ? [
            {
              severity: "high" as const,
              title: `${plural(weak.length, "page still has", "pages still have")} a placeholder title`,
              pages: urls(weak),
              evidence: [quoted("<title>", weak[0].title ?? "", weak[0].url), hint(weak[0])].filter((item) => item !== null),
              why: "It says nothing about the business, so it can't match what people search for.",
              fix: "Replace it with what the page offers and who offers it, for example \"Wedding cakes in Leeds | Business name\".",
              learnMore: DOCS.title,
            },
          ]
        : []),
    );
  },
};

/**
 * Groups different pages that share one value. Two addresses with the same
 * canonical and the same title are one page. The title has to match as well,
 * because a wrong canonical would otherwise hide every duplicate behind it.
 */
function shared(pages: PageFacts[], read: (page: PageFacts) => string | null): PageFacts[][] {
  const groups = new Map<string, Map<string, PageFacts>>();
  for (const page of pages) {
    const value = read(page)?.toLowerCase();
    if (!value) continue;
    const group = groups.get(value) ?? new Map<string, PageFacts>();
    const identity = page.canonicals[0] && new Set(page.canonicals).size === 1 ? `${page.canonicals[0]}|${page.title}|${page.h1s[0] ?? ""}` : page.url;
    if (!group.has(identity)) group.set(identity, page);
    groups.set(value, group);
  }
  return [...groups.values()].map((group) => [...group.values()]).filter((group) => group.length > 1);
}

function repeated(site: SiteFacts, read: (page: PageFacts) => string | null, finding: (groups: PageFacts[][]) => Extract<Outcome, { kind: "fail" }>["findings"][number]): Outcome {
  const missing = unread(site);
  if (missing) return missing;
  if (site.pages.length < 2) return skip("Needs at least two pages to compare.");
  const groups = shared(site.pages, read);
  return groups.length === 0 ? pass : fail(groups.flat().length / site.pages.length, finding(groups));
}

const titleUnique: Check = {
  id: "title-unique",
  category: "read",
  weight: 5,
  title: "No two pages share a title",
  run: (site) =>
    repeated(
      site,
      (page) => (page.title && !PLACEHOLDER_TITLE.test(page.title) ? page.title : null),
      (groups) => ({
        severity: "medium",
        title: `${groups.flat().length} pages share a title with another page`,
        pages: urls(groups.flat()),
        evidence: groups.slice(0, 3).map((group) => quoted(`Used on ${group.length} pages`, group[0]?.title ?? "", group[1]?.url)),
        why: "Search engines and people can't tell the pages apart in a list of results.",
        fix: "Give each page a title that says what only that page covers.",
        learnMore: DOCS.title,
      }),
    ),
};

const titleLength: Check = {
  id: "title-length",
  category: "read",
  weight: 2,
  title: "Titles are short enough to show in full",
  run: (site) =>
    perPage(
      site,
      (page) => (page.title?.length ?? 0) > 70,
      (bad) => ({
        severity: "low",
        title: `${plural(bad.length, "title is", "titles are")} likely to be cut off`,
        pages: urls(bad),
        evidence: bad.slice(0, 3).map((page) => quoted(`${page.title?.length} characters`, page.title ?? "", page.url, 160)),
        why: "Google sets no limit, but it trims titles to fit the screen, and around 60 characters usually fit. The end of these probably won't be seen.",
        fix: "Put the important words first and trim the rest.",
        learnMore: DOCS.title,
      }),
    ),
};

const description: Check = {
  id: "description",
  category: "read",
  weight: 5,
  title: "Every page has a description",
  run: (site) =>
    perPage(
      site,
      (page) => !page.description,
      (bad) => ({
        severity: "medium",
        title: `${plural(bad.length, "page has", "pages have")} no description`,
        pages: urls(bad),
        evidence: [measured('<meta name="description">', bad[0]?.description === "" ? "present but empty" : "missing", bad[0]?.url)],
        why: "It doesn't change ranking, but it's often the text under the link. Without it Google picks a fragment of the page, which may be a menu or a cookie notice.",
        fix: "Add one or two sentences to each page saying what it offers and for whom.",
        learnMore: DOCS.snippet,
      }),
    ),
};

const descriptionUnique: Check = {
  id: "description-unique",
  category: "read",
  weight: 2,
  title: "No two pages share a description",
  run: (site) =>
    repeated(
      site,
      (page) => page.description,
      (groups) => ({
        severity: "low",
        title: `${groups.flat().length} pages share a description with another page`,
        pages: urls(groups.flat()),
        evidence: groups.slice(0, 2).map((group) => quoted(`Used on ${group.length} pages`, group[0]?.description ?? "", group[1]?.url)),
        why: "The same text under different results doesn't help anyone choose between them.",
        fix: "Write one for each important page. For the rest, no description is better than a copied one.",
        learnMore: DOCS.snippet,
      }),
    ),
};

const mainHeading: Check = {
  id: "main-heading",
  category: "read",
  weight: 5,
  title: "Every page has a main heading",
  // Several h1s are fine. Google says so, and this check doesn't complain about them.
  run: (site) =>
    perPage(
      site,
      (page) => !isShell(page) && page.h1s.every((text) => text === ""),
      (bad) => ({
        severity: "medium",
        title: `${plural(bad.length, "page has", "pages have")} no main heading`,
        pages: urls(bad),
        evidence: [measured("<h1>", bad[0]?.h1s.length ? "present but empty" : "missing", bad[0]?.url)],
        why: "The main heading tells a reader, a screen reader and a crawler what the page is about. Google also uses it when it rewrites titles.",
        fix: "Mark the page's visible headline as an <h1>. Often it's already there as a styled <div> or <h2>.",
        learnMore: DOCS.headings,
      }),
    ),
};

const imageAlt: Check = {
  id: "image-alt",
  category: "read",
  weight: 5,
  title: "Images have alternative text",
  run(site) {
    const missing = unread(site);
    if (missing) return missing;
    const all = site.pages.flatMap((page) => page.images.map((image) => ({ ...image, page: page.url })));
    if (all.length === 0) return skip("No images were found in the HTML.");
    const bad = all.filter(({ hasAlt }) => !hasAlt);
    if (bad.length === 0) return pass;
    const unique = [...new Map(bad.map((image) => [image.src, image])).values()];
    return fail(bad.length / all.length, {
      severity: bad.length / all.length > 0.2 ? "medium" : "low",
      title: `${bad.length} of ${all.length} images have no alt attribute`,
      pages: [...new Set(bad.map(({ page }) => page))],
      evidence: unique.slice(0, 4).map(({ src, page }) => quoted("Image", src || "(no src)", page)),
      why: "Alt text is how people using screen readers, image search and AI systems that read HTML know what a picture shows.",
      fix: 'Describe each picture in a few words, for example alt="Three-tier lemon wedding cake". For pure decoration use an empty alt="" so it\'s skipped on purpose.',
      learnMore: DOCS.images,
    });
  },
};

const viewport: Check = {
  id: "viewport",
  category: "read",
  weight: 5,
  title: "Pages are set up for phones",
  run: (site) =>
    perPage(
      site,
      (page) => !page.hasViewport,
      (bad) => ({
        severity: "medium",
        title: `${plural(bad.length, "page isn't", "pages aren't")} set up for phone screens`,
        pages: urls(bad),
        evidence: [measured('<meta name="viewport">', "missing", bad[0]?.url)],
        why: "Phones show the page as a shrunken desktop site. Google indexes the mobile version.",
        fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to <head>, then look at the page on a phone.',
        learnMore: DOCS.mobile,
      }),
    ),
};

const language: Check = {
  id: "language",
  category: "read",
  weight: 2,
  title: "Pages say which language they're in",
  run: (site) =>
    perPage(
      site,
      (page) => !page.lang,
      (bad) => ({
        severity: "low",
        title: `${plural(bad.length, "page doesn't", "pages don't")} say which language ${bad.length === 1 ? "it's" : "they're"} in`,
        pages: urls(bad),
        evidence: [measured("<html lang>", "missing", bad[0]?.url)],
        why: "Screen readers need it to pronounce the text, and browsers use it to offer translation. Google works the language out by itself, so this is about people more than ranking.",
        fix: 'Add the language to the opening tag, for example <html lang="en">.',
        learnMore: DOCS.lang,
      }),
    ),
};

const pageSize: Check = {
  id: "page-size",
  category: "read",
  weight: 5,
  title: "Pages are small enough to be read to the end",
  run: (site) =>
    perPage(
      site,
      (page) => page.truncated,
      (bad) => ({
        severity: "high",
        title: `${plural(bad.length, "page's HTML is", "pages' HTML is")} over 2 MB`,
        pages: urls(bad),
        evidence: [measured("HTML size", "more than 2 MB, so reading stopped there", bad[0]?.url)],
        why: "Googlebot reads the first 2 MB of a page and ignores the rest. This check stops at the same point, so anything later wasn't looked at.",
        fix: "Look for images or data pasted into the HTML (long data: addresses, large JSON blocks) and move them into separate files.",
        learnMore: DOCS.size,
      }),
    ),
};

export const contentChecks: Check[] = [serverText, title, titleUnique, titleLength, description, descriptionUnique, mainHeading, imageAlt, viewport, language, pageSize];
