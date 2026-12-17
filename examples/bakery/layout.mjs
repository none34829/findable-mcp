const SITE = "https://larkspurbakery.example";

const hours = [
  ["Tuesday", "Friday", "07:30", "16:00"],
  ["Saturday", "Saturday", "08:00", "14:00"],
];

function businessData() {
  let json = `{
    "@context": "https://schema.org",
    "@type": "Bakery",
    "name": "Larkspur Bakery",
    "url": "${SITE}/",
    "telephone": "+44 1632 960123",
    "address": { "@type": "PostalAddress", "streetAddress": "14 Mill Lane", "addressLocality": "Thornby", "postalCode": "TB1 4LN", "addressCountry": "GB" },
    "openingHours": [`;
  for (const [from, to, opens, closes] of hours) json += `"${from.slice(0, 2)}-${to.slice(0, 2)} ${opens}-${closes}",`;
  return `${json}]
  }`;
}

const escape = (text) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function layout(page, body) {
  const path = page.slug === "index" ? "/" : `/${page.slug}`;
  const canonical = page.section ? `${SITE}/${page.section}` : `${SITE}${path}`;
  return `<!doctype html>
<html lang="en-GB">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(page.title ?? "My Site")}</title>
  ${page.description ? `<meta name="description" content="${escape(page.description)}">` : ""}
  ${page.draft ? `<meta name="robots" content="noindex">` : ""}
  <link rel="canonical" href="${canonical}">
  <meta property="og:site_name" content="Larkspur Bakery">
  <meta property="og:title" content="${escape(page.title ?? "Larkspur Bakery")}">
  ${page.image ? `<meta property="og:image" content="${SITE}${page.image}">` : ""}
  <link rel="stylesheet" href="/style.css">
  ${page.slug === "index" ? `<script type="application/ld+json">${businessData()}</script>` : ""}
  ${page.data ? `<script type="application/ld+json">${JSON.stringify(page.data)}</script>` : ""}
</head>
<body>
  <nav>
    <a href="/">Larkspur Bakery</a>
    <a href="/menu">Menu</a>
    <a href="/bread">Bread</a>
    <a href="/cakes">Cakes</a>
    <a href="/classes">Classes</a>
    <a href="/visit">Visit</a>
    <a href="/contact">Contact</a>
  </nav>
  <main>
${body.trim()}
  </main>
  <footer>
    <p>14 Mill Lane, Thornby TB1 4LN</p>
    <a href="/gift-cards">Gift cards</a>
    <a href="/allergens">Allergen guide</a>
  </footer>
</body>
</html>
`;
}
