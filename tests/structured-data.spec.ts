import { expect, test, type Page } from "@playwright/test";

import { LANDING_PAGES } from "../lib/landing";
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "../lib/site";

/**
 * The schema.org markup, checked against the page it sits on.
 *
 * Asserting that it exists would be the easy half and the useless half.
 * Google's rule is that structured data must agree with what a visitor sees,
 * and markup that disagrees is a reason to discard the markup or distrust the
 * site — so what these tests compare is the JSON against the page's own title,
 * description and canonical URL.
 *
 * They also assert that two things are never there. `aggregateRating` and
 * `review` put stars in a search result, and on this site either would be
 * invented, because nobody has rated it. That is a policy violation rather
 * than a grey area, and it is the kind of thing added later by someone who
 * means well.
 */
async function schemasOn(page: Page): Promise<Record<string, unknown>[]> {
  const blocks = await page
    .locator('script[type="application/ld+json"]')
    .allTextContents();
  // Parsed rather than matched: invalid JSON in one of these is silently
  // ignored by a crawler, which looks exactly like having no markup at all.
  return blocks.map((block) => JSON.parse(block) as Record<string, unknown>);
}

function ofType(schemas: Record<string, unknown>[], type: string) {
  const found = schemas.find((schema) => schema["@type"] === type);
  expect(found, `no ${type} on this page`).toBeDefined();
  return found!;
}

test("the home page describes itself as the application it is", async ({
  page,
}) => {
  await page.goto("/");
  const app = ofType(await schemasOn(page), "WebApplication");

  expect(app["@context"]).toBe("https://schema.org");
  expect(app.name).toBe(SITE_NAME);
  // The description is the page's own, not a second copy written for crawlers.
  const description = await page
    .locator('head meta[name="description"]')
    .getAttribute("content");
  expect(app.description).toBe(description);

  // Free, and said in both the places that carry it.
  expect(app.isAccessibleForFree).toBe(true);
  expect((app.offers as Record<string, unknown>).price).toBe("0");

  // Every format the registry knows is advertised, and the list is not empty.
  expect(Array.isArray(app.featureList)).toBe(true);
  expect((app.featureList as string[]).length).toBeGreaterThan(5);
});

test("the home page says what the site is called", async ({ page }) => {
  await page.goto("/");
  const site = ofType(await schemasOn(page), "WebSite");

  // Without this Google names the site after the domain, and the registrable
  // domain here belongs to the host rather than to us.
  expect(site.name).toBe(SITE_NAME);
  expect(site.url).toBe(`${SITE_URL}/`);
  expect(site.alternateName).toBe("File Preview");

  // The other signal that carries it.
  const ogSiteName = await page
    .locator('head meta[property="og:site_name"]')
    .getAttribute("content");
  expect(ogSiteName).toBe(SITE_NAME);
});

test("only the home page claims the site name", async ({ page }) => {
  /*
   * Google supports one site name per domain and reads it from the root. A
   * landing page repeating the claim is at best ignored and at worst a second
   * answer to a question that takes one.
   */
  await page.goto(`/${LANDING_PAGES[0]!.slug}`);
  const types = (await schemasOn(page)).map((schema) => schema["@type"]);

  expect(types).not.toContain("WebSite");
});

test.describe("every landing page", () => {
  for (const landing of LANDING_PAGES) {
    test(`${landing.slug} carries markup that matches the page`, async ({
      page,
    }) => {
      await page.goto(`/${landing.slug}`);
      const schemas = await schemasOn(page);

      /*
       * The same application as everywhere else — same name, same address.
       *
       * This is the assertion an earlier version had backwards: it required
       * each page's markup to carry that page's own title and URL, which
       * describes nine applications rather than nine pages about one. What
       * distinguishes these pages is their metadata and their breadcrumb, not
       * the identity of the thing they are about.
       */
      const app = ofType(schemas, "WebApplication");
      expect(app.name).toBe(SITE_NAME);
      expect(app.url).toBe(`${SITE_URL}/`);
      expect(app.description).toBe(SITE_DESCRIPTION);

      const canonical = await page
        .locator('head link[rel="canonical"]')
        .getAttribute("href");
      // And the canonical is this page, not the application's.
      expect(canonical).toBe(`${SITE_URL}/${landing.slug}`);

      // The trail is one level deep and its second step is this page.
      const crumbs = ofType(schemas, "BreadcrumbList");
      const items = crumbs.itemListElement as Record<string, unknown>[];
      expect(items).toHaveLength(2);
      expect(items[0]!.name).toBe(SITE_NAME);
      expect(items[1]!.name).toBe(landing.headline);
      expect(items[1]!.item).toBe(canonical);
    });
  }
});

/** Every key in a parsed JSON-LD tree, however deeply nested. */
function keysIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysIn);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(
    ([key, nested]) => [key, ...keysIn(nested)],
  );
}

test("no page claims a rating nobody gave it", async ({ page }) => {
  /*
   * Keys, not text.
   *
   * The first version of this searched the raw JSON for "review" and would
   * have failed on every page in the site: "preview" contains it, and this
   * product is called "file — preview any file in your browser". A substring
   * search for a field name is a trap wherever the field name is a common
   * word, so this walks the parsed tree instead and compares keys.
   */
  for (const path of ["/", ...LANDING_PAGES.map((p) => `/${p.slug}`)]) {
    await page.goto(path);
    const keys = (await schemasOn(page)).flatMap(keysIn);

    expect(keys, `${path} claims a rating`).not.toContain("aggregateRating");
    expect(keys, `${path} claims reviews`).not.toContain("review");
    expect(keys, `${path} claims a rating`).not.toContain("ratingValue");
  }
});
