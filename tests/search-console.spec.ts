import { expect, test } from "@playwright/test";

/**
 * The file that keeps this site verified in Google Search Console.
 *
 * It is a 53-byte text file with an .html extension, issued by Google and
 * committed verbatim. Its only job is to be reachable at the root — the
 * content is the filename repeated, which is how Google checks that whoever
 * put it there was given it.
 *
 * It is tested because of how it fails. Nothing imports it, nothing links to
 * it, and it looks exactly like debris someone would tidy out of `public/`.
 * If it goes, verification lapses quietly: the site keeps working, the search
 * data stops arriving, and the connection between the two is not obvious
 * weeks later. A deleted file should fail a build, not a quarter.
 *
 * Google also requires that an address with no file behind it answers 404
 * rather than 200 — a site that answers everything proves nothing by
 * answering this. That is already covered: `tests/landing.spec.ts` asserts an
 * unknown slug is a 404, which it is because `dynamicParams` is off.
 */
const FILE = "googlebcb6b6b03ed67130.html";

test("the Search Console verification file is served from the root", async ({
  request,
}) => {
  const response = await request.get(`/${FILE}`);

  expect(response.status()).toBe(200);
  // Exact, not "contains": Google reads the whole body.
  expect(await response.text()).toBe(`google-site-verification: ${FILE}`);
});
