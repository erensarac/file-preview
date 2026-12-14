/**
 * The canonical origin.
 *
 * Absolute URLs are needed for canonical tags, Open Graph and the sitemap, and
 * they have to match the deployed origin or they point somewhere else. Vercel
 * exposes the production domain as VERCEL_PROJECT_PRODUCTION_URL, which is
 * correct on preview deployments too — unlike VERCEL_URL, which is the
 * per-deployment hostname and would make previews claim to be canonical.
 */
export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : "http://localhost:3000");

/**
 * The product's name and its one-line description.
 *
 * Here rather than in `app/layout.tsx` because three things now say them: the
 * page metadata, the Open Graph card and the structured data a search engine
 * reads. Structured data that disagrees with the page it sits on is worse than
 * none — Google treats a mismatch as a reason to distrust the markup — so the
 * three cannot be allowed to drift apart by hand.
 */
export const SITE_NAME = "file";

export const SITE_DESCRIPTION =
  "Open PDF, Excel, Word, CSV, Markdown and JSON files instantly. " +
  "Most formats are read in your browser and never uploaded.";
