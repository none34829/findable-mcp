import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The test sites. What is wrong with each one is written down in truth/*.json. */

type Reply = { status?: number; headers?: Record<string, string>; body?: string | Buffer };
type Routes = Record<string, Reply | ((request: http.IncomingMessage) => Reply)>;

export interface RunningSite {
  origin: string;
  close: () => Promise<void>;
}

const HTML = { "content-type": "text/html; charset=utf-8" };
const text = (body: string): Reply => ({ headers: { "content-type": "text/plain; charset=utf-8" }, body });
const sitemap = (host: string, paths: string[]): Reply => ({
  headers: { "content-type": "application/xml" },
  body: `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((path) => `<url><loc>https://${host}${path}</loc></url>`).join("")}</urlset>`,
});

async function listen(server: http.Server): Promise<RunningSite> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const routes = (table: Routes, fallback: Reply = { status: 404, headers: HTML, body: "<!doctype html><title>Not found</title><h1>Not found</h1>" }) =>
  listen(
    http.createServer((request, response) => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const entry = table[path] ?? fallback;
      const { status = 200, headers = HTML, body = "" } = typeof entry === "function" ? entry(request) : entry;
      response.writeHead(status, headers).end(body);
    }),
  );

interface PageOptions {
  host: string;
  path: string;
  title: string;
  description?: string | null;
  canonical?: string;
  head?: string;
  image?: string | null;
  data?: object | null;
  headers?: Record<string, string>;
}

/** A page with nothing wrong with it, unless the options say so. */
function page({ host, path, title, description, canonical, head = "", image, data, headers }: PageOptions, body: string): Reply {
  return {
    headers: { ...HTML, ...headers },
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
${description === null ? "" : `<meta name="description" content="${description ?? `${title}. Details, prices and how to book.`}">`}
<link rel="canonical" href="${canonical ?? `https://${host}${path}`}"><meta property="og:title" content="${title}">
${image === null ? "" : `<meta property="og:image" content="${image ?? `https://${host}/card.png`}">`}
${data ? `<script type="application/ld+json">${JSON.stringify(data)}</script>` : ""}${head}</head><body>${body}</body></html>`,
  };
}

const CARD: Reply = { headers: { "content-type": "image/png" }, body: Buffer.from("89504e470d0a1a0a", "hex") };

async function bakery(): Promise<RunningSite> {
  // The sample is plain JavaScript on purpose, so TypeScript is told what it exports.
  const load = async (file: string) => (await import(new URL(`../examples/bakery/${file}`, import.meta.url).href)) as unknown;
  const { build } = (await load("build.mjs")) as { build: (out: string) => Promise<string> };
  const { site } = (await load("serve.mjs")) as { site: (folder: string) => http.Server };
  return listen(site(await build(join(tmpdir(), "findable-eval-bakery"))));
}

const app = () =>
  routes(
    {
      "/app.js": { headers: { "content-type": "text/javascript" }, body: "document.getElementById('root').innerHTML='<h1>Book a court</h1><img src=/court.jpg>'" },
    },
    {
      body: `<!doctype html><html lang="en"><head><meta charset="UTF-8" /><link rel="icon" href="/vite.svg" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Vite + React + TS</title><script type="module" crossorigin src="/app.js"></script></head><body><div id="root"></div></body></html>`,
    },
  );

const locked = () => {
  const host = "harbourlightrooms.example";
  return routes({
    "/robots.txt": text("User-agent: *\nDisallow: /\n"),
    "/": page({ host, path: "/", title: "Harbour Light Rooms", description: null }, "<h1>Harbour Light Rooms</h1><p>Three rooms over the harbour.</p>"),
    "/card.png": CARD,
  });
};

const outage = () => {
  const host = "northgatecycles.example";
  return routes({
    "/robots.txt": { status: 503, headers: { "content-type": "text/plain" }, body: "Service Unavailable" },
    "/sitemap.xml": sitemap(host, ["/"]),
    "/": page({ host, path: "/", title: "Northgate Cycles, repairs and servicing" }, "<h1>Bike repairs</h1><p>Most repairs are done the same day.</p>"),
    "/card.png": CARD,
  });
};

const moved = () => {
  const host = "tidewellkayaks.example";
  const business = { "@context": "https://schema.org", "@type": "Organization", name: "Tidewell Kayaks", url: `https://${host}/` };
  const nav = '<nav><a href="/start">Home</a> <a href="/tours">Tours</a> <a href="/lessons">Lessons</a> <a href="/hire">Hire</a> <a href="/gallery">Photos</a></nav>';
  const photo = `<img alt="Kayaks on the shingle at low tide" src="data:image/jpeg;base64,${"A".repeat(2_300_000)}">`;
  const to = (location: string): Reply => ({ status: 301, headers: { location } });
  return routes({
    "/robots.txt": text(`User-agent: *\nDisallow: /prices\n\nSitemap: https://${host}/sitemap.xml\n`),
    "/sitemap.xml": sitemap(host, ["/start", "/tours", "/lessons", "/hire", "/gallery", "/prices"]),
    "/": to("/index.php"),
    "/index.php": to("/home"),
    "/home": to("/start"),
    "/start": page({ host, path: "/start", title: "Tidewell Kayaks", image: "/card.png", data: business }, `${nav}<h1>Kayaks on the Tidewell estuary</h1><p>Tours, lessons and hire from the slipway by the old ferry.</p>`),
    "/tours": page({ host, path: "/tours", title: "Estuary tours by kayak", canonical: "https://tidewell-kayaks-old.example/tours" }, `${nav}<h1>Estuary tours</h1><p>Two hours with a guide. Dates for summer 2025: 12 July, 9 August, 6 September.</p>`),
    "/lessons": page({ host, path: "/lessons", title: "Kayak lessons for beginners", canonical: "https://tidewell-kayaks-old.example/lessons" }, `${nav}<h1></h1><h2>Lessons</h2><p>Four people to one teacher, in water you can stand up in.</p>`),
    "/hire": page(
      { host, path: "/hire", title: "Kayak hire by the hour", headers: { "x-robots-tag": "noindex" }, data: { "@context": "https://schema.org", "@type": "Product", name: "Single kayak hire" } },
      `${nav}<h1>Kayak hire</h1><p>Singles and doubles, with a buoyancy aid and a dry bag.</p>`,
    ),
    "/gallery": page({ host, path: "/gallery", title: "Photos from the estuary" }, `${nav}<h1>Photos</h1>${photo}<p>Taken by people who came out with us. Ask before you use one.</p>`),
    "/prices": page({ host, path: "/prices", title: "Prices" }, `${nav}<h1>Prices</h1>`),
    "/card.png": CARD,
  });
};

const guesthouse = () => {
  const host = "keepersguesthouse.example";
  const nav =
    '<nav><a href="/">Home</a> <a href="/rooms">Rooms</a> <a href="/walks">Walks</a> <a href="/notes">Notes</a> <a href="/find-us">Find us</a> <a href="/account">My booking</a> <a href="/guestbook">Guest book</a> <a href="/private/rota">Staff</a> <a href="mailto:hello@keepersguesthouse.example">Write</a> <a href="tel:+441632960321">Call</a> <a href="#top">Top</a> <a href="javascript:void(0)">Menu</a></nav>';
  const data = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", "@id": `https://${host}/#site`, url: `https://${host}/`, publisher: { "@id": `https://${host}/#business` } },
      { "@type": "LodgingBusiness", "@id": `https://${host}/#business`, name: "The Keeper's Guesthouse", address: { "@type": "PostalAddress", streetAddress: "Point Road", addressLocality: "Saltby" } },
    ],
  };
  const rooms = (path: string, title: string) => page({ host, path, title, canonical: "/rooms" }, `${nav}<h1>Rooms</h1><p>Four rooms, two facing the sea. Breakfast is included and goes on until ten.</p>`);
  return routes({
    "/robots.txt": text(`User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /private/\nSitemap: https://${host}/sitemap.xml`),
    "/sitemap.xml": sitemap(host, ["/", "/rooms", "/walks", "/notes", "/find-us", "/guestbook"]),
    "/": page(
      { host, path: "/", title: "The Keeper&#39;s Guesthouse &amp; Tea Room, Saltby", data, headers: { "x-robots-tag": "otherbot: noindex" } },
      `${nav}<svg viewBox="0 0 10 10"><title>Lighthouse</title><circle r="4"/></svg><h1>Sleep in the keeper's house</h1><img src="/wave.svg" alt=""><p>The light still turns. You stop noticing it by the second night.</p><h1>Tea room</h1><p>Open to everybody from two until five.</p>`,
    ),
    "/rooms": rooms("/rooms", "Rooms at the Keeper&#39;s Guesthouse"),
    "/rooms/print": rooms("/rooms/print", "Rooms at the Keeper&#39;s Guesthouse"),
    "/walks": {
      headers: { "content-type": "text/html" },
      body: Buffer.from(
        `<!doctype html><html lang="en"><head><meta charset="windows-1252"><meta name=viewport content="width=device-width"><title>Walks from the door \x96 Saltby</title><meta name='description' content='Three walks from the guesthouse, "the short one" included.'><link rel="canonical" href="/walks"><meta property="og:title" content="Walks"><meta property="og:image" content="https://${host}/card.png"></head><body>${nav}<h1>Walks</h1><p>The caf\xe9 at the far end of the long one closes at four.</p><a href="/rooms/print">Print the room list</a></body></html>`,
        "latin1",
      ),
    },
    "/notes": page(
      { host, path: "/notes", title: "Notes for other guesthouse owners", head: '<!-- <meta name="robots" content="noindex"> --><template><meta name="robots" content="noindex"></template>' },
      `${nav}<h1>What we learned building this site</h1><p>Our first version had <code>&lt;meta name="robots" content="noindex"&gt;</code> on every page for a year, and noindex does exactly what it says.</p>`,
    ),
    "/find-us": page({ host, path: "/find-us", title: "Find us" }, `${nav}<h1>Find us</h1><p>End of Point Road.</p><script>console.log("map")</script>`),
    "/account": { status: 403, headers: HTML, body: "<h1>Please sign in</h1>" },
    "/guestbook": (request) => (request.method === "HEAD" ? { status: 405, headers: { allow: "GET" } } : page({ host, path: "/guestbook", title: "Guest book" }, `${nav}<h1>Guest book</h1><p>"Slept like a stone." June</p>`)),
    "/private/rota": page({ host, path: "/private/rota", title: "Rota" }, "<h1>Rota</h1>"),
    "/card.png": CARD,
    "/wave.svg": { headers: { "content-type": "image/svg+xml" }, body: "<svg/>" },
  });
};

export const SITES = { bakery, app, locked, outage, moved, guesthouse } as const;
export type SiteName = keyof typeof SITES;
