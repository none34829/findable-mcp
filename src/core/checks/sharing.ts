import { absolute, type SiteFacts } from "../crawl.js";
import type { PageFacts } from "../page.js";
import { fail, measured, pass, plural, quoted, skip, unread, type Check, type FindingDraft } from "./types.js";

/** Does the site describe itself to machines, and look right when a link is shared? */

const DOCS = {
  intro: "https://developers.google.com/search/docs/appearance/structured-data/intro-structured-data",
  organization: "https://developers.google.com/search/docs/appearance/structured-data/organization",
  localBusiness: "https://developers.google.com/search/docs/appearance/structured-data/local-business",
  openGraph: "https://ogp.me/",
  aiGuide: "https://developers.google.com/search/docs/fundamentals/ai-optimization-guide",
  llms: "https://llmstxt.org/",
} as const;

const GOOGLE = "https://developers.google.com/search/docs/appearance/structured-data";

type Node = Record<string, unknown>;
type Requirement = string | { anyOf: string[] };

const LOCAL_BUSINESS: Requirement[] = ["name", "address"];

/**
 * Fields Google lists as required for a rich result, read from its docs in
 * December 2026. Types whose fields are all optional (Article, Organization)
 * aren't here. FAQPage isn't either: Google stopped showing those in May 2026.
 */
const REQUIRED: Record<string, { fields: Requirement[]; doc: string }> = {
  ...Object.fromEntries(
    ["LocalBusiness", "Restaurant", "Bakery", "CafeOrCoffeeShop", "BarOrPub", "Store", "Dentist", "Physician", "MedicalClinic", "LegalService", "Attorney", "AccountingService", "RealEstateAgent", "HairSalon", "BeautySalon", "DaySpa", "AutoRepair", "Plumber", "Electrician", "HVACBusiness", "RoofingContractor", "GeneralContractor", "HomeAndConstructionBusiness", "ProfessionalService", "Hotel", "LodgingBusiness", "ExerciseGym", "SportsActivityLocation"].map(
      (type) => [type, { fields: LOCAL_BUSINESS, doc: `${GOOGLE}/local-business` }],
    ),
  ),
  Product: { fields: ["name", { anyOf: ["offers", "review", "aggregateRating"] }], doc: `${GOOGLE}/product-snippet` },
  Event: { fields: ["name", "startDate", "location"], doc: `${GOOGLE}/event` },
  JobPosting: { fields: ["title", "description", "datePosted", "hiringOrganization", { anyOf: ["jobLocation", "applicantLocationRequirements"] }], doc: `${GOOGLE}/job-posting` },
  Recipe: { fields: ["name", "image"], doc: `${GOOGLE}/recipe` },
  VideoObject: { fields: ["name", "thumbnailUrl", "uploadDate"], doc: `${GOOGLE}/video` },
  BreadcrumbList: { fields: ["itemListElement"], doc: `${GOOGLE}/breadcrumb` },
  SoftwareApplication: { fields: ["name", "offers", { anyOf: ["aggregateRating", "review"] }], doc: `${GOOGLE}/software-app` },
};

const typesOf = (node: Node) => [node["@type"]].flat().filter((type): type is string => typeof type === "string").map((type) => type.replace(/^https?:\/\/schema\.org\//, ""));

const isEmpty = (value: unknown) => value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

/** { "@id": "…" } on its own is a pointer to another block, not an incomplete one. */
const isReference = (node: Node) => Object.keys(node).every((key) => key.startsWith("@"));

const structuredData: Check = {
  id: "structured-data",
  category: "quoted",
  weight: 5,
  title: "The first page describes the business in structured data",
  run(site) {
    const missing = unread(site);
    if (missing) return missing;
    if (site.mode === "page") return skip("Only checked when the whole site is.");
    const first = site.pages[0] as PageFacts;
    if (first.jsonLd.length > 0 || first.hasMicrodata) return pass;
    const elsewhere = site.pages.some((page) => page.jsonLd.length > 0 || page.hasMicrodata);
    return fail(elsewhere ? 0.5 : 1, {
      severity: elsewhere ? "low" : "medium",
      title: elsewhere ? "The first page has no structured data, though other pages do" : "The site has no structured data",
      pages: [first.url],
      evidence: [measured("Looked for", `JSON-LD and microdata on ${plural(site.pages.length, "page")}`, first.url)],
      why: "Structured data states the name, logo, address and opening hours in a form that can't be misread, and it makes pages eligible for richer Google results. Google says it isn't needed for its AI answers, so treat it as clarity, not a trick.",
      fix: `Add an Organization block to the first page (use LocalBusiness if customers visit you). Start from: <script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "Organization", name: "Your business name", url: `${site.origin}/`, logo: `${site.origin}/logo.png` })}</script>`,
      learnMore: DOCS.organization,
    });
  },
};

const structuredDataValid: Check = {
  id: "structured-data-valid",
  category: "quoted",
  weight: 10,
  title: "Structured data can be parsed",
  run(site) {
    const missing = unread(site);
    if (missing) return missing;
    const withData = site.pages.filter((page) => page.jsonLd.length > 0);
    if (withData.length === 0) return skip("There was no JSON-LD to check.");
    const bad = withData.filter((page) => page.jsonLd.some(({ error }) => error));
    if (bad.length === 0) return pass;
    return fail(bad.length / withData.length, {
      severity: "high",
      title: `Structured data on ${plural(bad.length, "page")} is broken, so it's ignored`,
      pages: bad.map(({ url }) => url),
      evidence: bad.slice(0, 3).flatMap((page) => {
        const block = page.jsonLd.find(({ error }) => error);
        return block ? [quoted("Parser said", block.error ?? "", page.url), quoted("Block starts", block.raw, page.url, 120)] : [];
      }),
      why: "One stray comma or quote makes the whole block unreadable. Nothing on the page looks wrong, so it can stay broken for years.",
      fix: "Fix the JSON and run it through https://validator.schema.org. If a template builds it, use the language's JSON encoder instead of joining strings.",
      learnMore: DOCS.intro,
    });
  },
};

const structuredDataComplete: Check = {
  id: "structured-data-complete",
  category: "quoted",
  weight: 5,
  title: "Structured data has the fields Google requires",
  run(site) {
    const missing = unread(site);
    if (missing) return missing;
    const found: { page: string; type: string; absent: string[]; doc: string }[] = [];
    let examined = 0;
    for (const page of site.pages) {
      for (const node of page.jsonLd.flatMap(({ nodes }) => nodes)) {
        if (isReference(node)) continue;
        for (const type of typesOf(node)) {
          const rule = REQUIRED[type];
          if (!rule) continue;
          examined += 1;
          const absent = rule.fields.flatMap((field) => (typeof field === "string" ? (isEmpty(node[field]) ? [field] : []) : field.anyOf.every((name) => isEmpty(node[name])) ? [field.anyOf.join(" or ")] : []));
          if (absent.length > 0) found.push({ page: page.url, type, absent, doc: rule.doc });
        }
      }
    }
    if (examined === 0) return skip("No block of a type with required fields was found.");
    const first = found[0];
    if (!first) return pass;
    const kinds = new Map<string, (typeof found)[number] & { pages: Set<string> }>();
    for (const entry of found) {
      const key = `${entry.type}: ${entry.absent.join()}`;
      const kind = kinds.get(key) ?? { ...entry, pages: new Set<string>() };
      kinds.set(key, { ...kind, pages: kind.pages.add(entry.page) });
    }
    const noReviews = found.some(({ absent }) => absent.some((field) => /aggregateRating|review/.test(field)));
    const noAddress = found.some(({ absent, doc }) => absent.includes("address") && doc.endsWith("/local-business"));
    return fail(found.length / examined, {
      severity: "medium",
      title: `Structured data is missing fields Google requires (${[...new Set(found.map(({ type }) => type))].join(", ")})`,
      pages: [...new Set(found.map(({ page }) => page))],
      evidence: [...kinds.values()].slice(0, 4).map(({ page, type, absent, pages }) => measured(type, `missing ${absent.join(", ")}, on ${plural(pages.size, "page")}`, page)),
      why: "Google lists these fields as required. Without them the page can't get the rich result that type is for.",
      fix: `Add the missing fields with real values that also appear on the page.${noAddress ? " If customers don't visit you and there's no public address, change the type to Organization, which has no required fields." : ""}${noReviews ? " Never make up a rating or review. Without real ones, leave the block as it is. It still describes the page, it just won't get the stars." : ""}`,
      learnMore: first.doc,
    });
  },
};

const sharePreview: Check = {
  id: "share-preview",
  category: "quoted",
  weight: 5,
  title: "Shared links show a title and a picture",
  run(site) {
    const missing = unread(site);
    if (missing) return missing;
    const lacking = site.pages
      .map((page) => ({ page, absent: ["og:title", "og:image"].filter((key) => !page.openGraph[key] && !page.openGraph[key.replace("og:", "twitter:")]) }))
      .filter(({ absent }) => absent.length > 0);
    const first = lacking[0];
    if (!first) return pass;
    return fail(lacking.length / site.pages.length, {
      severity: "medium",
      title: `${plural(lacking.length, "page")} won't show a proper preview when shared`,
      pages: lacking.map(({ page }) => page.url),
      evidence: lacking.slice(0, 3).map(({ page, absent }) => measured("Missing", absent.join(" and "), page.url)),
      why: "WhatsApp, LinkedIn, Slack and iMessage build their link cards from these tags. Without them a shared link is bare text, or shows whatever image the app picks.",
      fix: 'Add og:title, og:description and og:image to each page\'s <head>. A 1200 by 630 pixel image works everywhere. Use the full https:// address for the image.',
      learnMore: DOCS.openGraph,
    });
  },
};

const previewImage: Check = {
  id: "preview-image",
  category: "quoted",
  weight: 5,
  title: "Preview images load",
  run(site) {
    const missing = unread(site);
    if (missing) return missing;
    const withImage = site.pages.filter((page) => page.openGraph["og:image"]);
    if (withImage.length === 0) return skip("No page names a preview image.");
    const findings: FindingDraft[] = [];
    const relative = withImage.filter((page) => !/^https?:\/\//i.test(page.openGraph["og:image"] ?? ""));
    if (relative[0]) {
      findings.push({
        severity: "medium",
        title: "The preview image address is incomplete",
        pages: relative.map(({ url }) => url),
        evidence: [quoted("og:image", relative[0].openGraph["og:image"] ?? "", relative[0].url)],
        why: "Link previews are built away from your site, where an address without a domain leads nowhere. Many apps will show no picture.",
        fix: `Use the full address, starting with ${site.origin}/`,
        learnMore: DOCS.openGraph,
      });
    }
    const dead = withImage.filter((page) => {
      const result = resultFor(site, page);
      return result !== undefined && ("failed" in result || result.status >= 400 || /text\/html/i.test(result.contentType));
    });
    if (dead[0]) {
      const result = resultFor(site, dead[0]);
      findings.push({
        severity: "medium",
        title: "The preview image doesn't load",
        pages: dead.map(({ url }) => url),
        evidence: [quoted(result && "status" in result ? `Answers HTTP ${result.status}, ${result.contentType || "no type"}` : "Didn't load", dead[0].openGraph["og:image"] ?? "", dead[0].url)],
        why: "Shared links show an empty box or no picture at all.",
        fix: "Upload the image again or correct the address, then open it in a private browser window to be sure it's public.",
        learnMore: DOCS.openGraph,
      });
    }
    if (findings.length === 0) return withImage.some((page) => resultFor(site, page)) ? pass : skip("The preview images couldn't be opened.");
    return fail(new Set([...relative, ...dead]).size / withImage.length, ...findings);
  },
};

function resultFor(site: SiteFacts, page: PageFacts) {
  const image = absolute(page.openGraph["og:image"] ?? "", page.url);
  return image ? site.previewImages.get(site.toLocal(image)) : undefined;
}

const llmsTxt: Check = {
  id: "llms-txt",
  category: "quoted",
  // Worth nothing on purpose. Google says it ignores the file, and no AI
  // company's crawler page says it reads one.
  weight: 0,
  title: "There is an llms.txt (optional, not scored)",
  run(site) {
    const { state, problem } = site.llms;
    if (state === "not_checked") return skip(problem ?? "Only checked when the whole site is.");
    if (state === "found") return pass;
    const file = `${site.origin}/llms.txt`;
    if (state === "invalid") {
      return fail(1, {
        severity: "info",
        title: "llms.txt is there but doesn't follow the format",
        evidence: [measured("Problem", problem ?? "", file)],
        why: "Tools that do read the file expect a title line first.",
        fix: "Start the file with one line: # Your business name",
        learnMore: DOCS.llms,
      });
    }
    return {
      kind: "pass",
      notes: [
        {
          severity: "info",
          title: "No llms.txt, and that's fine",
          evidence: [measured("Answer", "not found", file)],
          why: "Some coding tools read this file. Google says Search ignores it. It isn't scored here, and nobody should sell it to you as a fix.",
          fix: "Skip it unless you publish documentation that developers feed to AI tools.",
          learnMore: DOCS.aiGuide,
        },
      ],
    };
  },
};

export const sharingChecks: Check[] = [structuredData, structuredDataValid, structuredDataComplete, sharePreview, previewImage, llmsTxt];
