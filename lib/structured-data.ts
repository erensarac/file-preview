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

/**
 * A landing page: the same application, described by the one format that page
 * is about, with its own name and description so the nine pages do not read as
 * one page repeated.
 */
export function landingSchema(page: LandingPage): JsonLd {
  return {
    ...siteSchema(),
    name: page.title,
    url: `${SITE_URL}/${page.slug}`,
    description: page.description,
  };
}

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
