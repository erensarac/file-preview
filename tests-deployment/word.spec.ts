import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { FIXTURE_DIR } from "../tests/fixtures";

/**
 * A Word document, opened on the platform.
 *
 * This was missing, and its absence was the shape of a familiar problem: two
 * of the three server-parsed formats are Excel, and both were checked here,
 * while Word — the third, and the one with the longest chain behind it — was
 * not. A release that broke it would have left this suite green.
 *
 * Word's chain is the longest because it does not end at the parser. mammoth
 * turns the document into HTML, and that HTML has to be sanitised before
 * anything renders it. It used to be sanitised here, on the server, through
 * `isomorphic-dompurify` and so through jsdom — which is exactly what this
 * check caught failing, on its first run, on a Node the deployment had been
 * running for months. The sanitiser now runs in the browser, so what this
 * exercises is the whole route: upload, parse in a child process, return
 * unsanitised HTML, clean it in the tab, render it. Nothing about that is
 * reproduced by a local run.
 *
 * The Turkish line is deliberate. It is the one assertion here that fails if
 * the text survives but its encoding does not — a failure that looks like
 * success in every other respect, and which a document full of ASCII would
 * never reveal.
 */
test("a Word document opens on the deployment", async ({ page }) => {
  const posts: string[] = [];
  const started = Date.now();
  page.on("response", (response) => {
    if (response.request().method() !== "POST") return;
    posts.push(`${response.status()} after ${Date.now() - started} ms`);
  });

  await page.goto("/");
  await page.setInputFiles(
    'input[type="file"]',
    join(FIXTURE_DIR, "summary.docx"),
  );

  const parsed = page.getByText("This paragraph came out of a real .docx file.");
  // Scoped to `main`: `[role="alert"]` on its own also matches Next's route
  // announcer, which is always present and always empty.
  const failed = page.locator('main [role="alert"]');

  const outcome = await Promise.race([
    parsed.first().waitFor({ state: "visible", timeout: 90_000 }).then(() => "parsed"),
    failed.first().waitFor({ state: "visible", timeout: 90_000 }).then(() => "refused"),
  ]).catch(() => "neither");

  // Printed rather than deduced from an absence: "the text never appeared"
  // names none of the things that could have stopped it.
  console.log(`  outcome: ${outcome}`);
  for (const text of await failed.allInnerTexts()) console.log(`  message: ${text}`);
  for (const post of posts) console.log(`  POST ${post}`);

  await expect(parsed).toBeVisible();

  /*
   * The first line, and deliberately asserted as text rather than as a
   * heading. The fixture styles it `Heading1`, but it ships no styles.xml,
   * and nothing in the local suite establishes that mammoth turns that into
   * an <h1>. A deployment check is the wrong place to find out: it would fail
   * against production over an assumption about a fixture.
   */
  await expect(page.locator(".rendered-doc")).toContainText("Quarterly Summary");

  // The encoding survived the whole chain, not just the text.
  await expect(page.getByText("Bir de Türkçe satır: şığüöç.")).toBeVisible();

  await expect(page.getByText("converted on server")).toBeVisible();
});
