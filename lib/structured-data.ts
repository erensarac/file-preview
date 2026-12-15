import { FORMATS } from "./formats";
import type { LandingPage } from "./landing";
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "./site";

/**
 * What this site tells a search engine it is.
 *
 * Everything below is schema.org markup, which is how a result becomes
 * something richer than a blue link. It is generated from the same constants
 * the pages render from, for a reason that is not tidiness: Google's policy is
 * that structured data must match what a visitor sees, and markup it finds
 * disagreeing with the page is a reason to ignore the markup — or the site.
 * Derived values cannot disagree.
 *
 * Two things are deliberately absent.
 *
 * There is no `aggregateRating` and no `review`. Both would light up stars in
 * a search result, and both would be invented: nobody has rated this. That is
 * a straightforward violation rather than a grey area, and the temptation is
 * real enough that `tests/structured-data.spec.ts` asserts neither ever
 * appears.
 *
 * There is no `datePublished` or `dateModified` either. A date that updates on
 * every deployment describes the build, not the page, and is exactly the
 * pattern that teaches a crawler to disregard the field.
 */

/** JSON-LD is loosely typed by nature; this says so rather than reaching for `any`. */
export type JsonLd = Record<string, unknown>;

/**
 * The formats, as a plain list for `featureList`.
 *
 * From the registry, so a format added there is advertised here by the same
 * one-line change — and one that is removed stops being advertised.
 */
function formatNames(): string[] {
  return [...new Set(FORMATS.map((format) => format.label))];
}

/**
 * What this site is called.
 *
 * Without it Google derives a name from the domain, and the registrable
 * domain here is `vercel.app` — so the results said **Vercel**, which is the
 * host rather than the thing being hosted.
 *
 * This has to live on the home page and nowhere else: Google supports one
 * site name per domain or subdomain and reads it from the root. A subdomain
 * counts, which is the only reason this works at all before there is a domain
 * of our own.
 *
 * `alternateName` is the second option it may fall back on, and it earns its
 * place here: `file` alone is a common word, and a search engine deciding it
 * is too generic to be a name has somewhere else to look.
 */
export function websiteSchema(): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: SITE_NAME,
    alternateName: "File Preview",
    url: `${SITE_URL}/`,
  };
}

/** The product itself, as it appears on the home page. */
export function siteSchema(): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: SITE_NAME,
    url: `${SITE_URL}/`,
    description: SITE_DESCRIPTION,
    applicationCategory: "UtilitiesApplication",
    // It runs in a browser, so it runs anywhere one does.
    operatingSystem: "Any",
    browserRequirements: "Requires JavaScript.",
    featureList: formatNames(),
    // True, and the two fields that say it: free, and free without an account.
    isAccessibleForFree: true,
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
  };
}

/*
 * There is no per-landing-page variant of the above, and that is the point.
 *
 * The first version gave each landing page its own `name` and `url`, taken
 * from that page — which describes nine applications called nine different
 * things at nine different addresses. There is one application. It is called
 * `file` and it lives at the root; a landing page is a page *about* it, which
 * is what the page's own title, description and canonical URL already say,
 * and what the breadcrumb below says in markup.
 *
 * So every page declares the same application. Repeating identical markup
 * across a site is ordinary — it is how an organisation or a logo is
 * declared — and it is the thing that lets a search engine collect nine pages
 * under one entity instead of scattering them.
 */

/**
 * Where a landing page sits: one level under the home page.
 *
 * Modest, but it is true, it matches the link the page actually renders back
 * to the home page, and it is what lets a result show a path rather than a
 * bare URL.
 */
export function breadcrumbSchema(page: LandingPage): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: SITE_NAME,
        item: `${SITE_URL}/`,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: page.headline,
        item: `${SITE_URL}/${page.slug}`,
      },
    ],
  };
}
