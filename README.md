# file

Open a spreadsheet, document or data file in the browser without installing
anything. PDF, Excel, Word, images, CSV, TSV, Markdown, JSON and plain
text/code today; the architecture is built so adding the next format is a
small, local change.

## The idea

Instead of one site per format, one site for all of them. The user's problem is
never "I need an XLSX viewer" — it's "I have a file and nothing to open it
with." Format is our concern, not theirs.

## Where files are parsed

This is the one design decision everything else follows from. Each format
declares a `runtime` in `lib/formats.ts`:

| Runtime  | Formats                                     | What happens                                                             |
| -------- | ------------------------------------------- | ------------------------------------------------------------------------ |
| `client` | CSV, TSV, Markdown, JSON, text, PDF, images, archives | Read with the File API in the tab. **Never sent anywhere.**    |
| `server` | Excel (xlsx/xlsm), Excel 97 (xls), Word (docx) | Posted to a server action, parsed in memory, discarded with the request. |

Eight of the eleven formats never leave the device; the three that do are the
ones whose parsers are too heavy to ship to a browser.

Text formats stay local because they can — that privacy guarantee is the
product's main differentiator, so it is given up only where a parser is genuinely
too heavy to ship to the browser. Moving a format between runtimes is a one-word
change plus a parser in the other file; nothing in the UI knows the difference.

The split is covered by a test rather than just asserted: opening a CSV must
produce zero network requests, and opening an XLSX must produce exactly one.

## Layout

```
lib/formats.ts          Format registry + detection. No parsing deps — imported by both sides.
lib/languages.ts        Extension → syntax grammar, one lazy import per grammar.
lib/highlight.ts        Shiki highlighter, built on first use and reused.
lib/preview.ts          The Preview union every adapter returns and every viewer renders.
lib/adapters/client.ts  Browser parsers (papaparse, marked, JSON, PDF passthrough).
lib/adapters/server.ts  Server parsers (exceljs, mammoth). `server-only`.
lib/parse-runner.ts     Runs a parse in a child process with a time and memory ceiling.
lib/parse-child.mjs     What that process runs. Loaded by path, so it is not bundled.
lib/telemetry.ts        The shape of a failure report, and what it may not carry.
app/actions/preview.ts  The upload API, as a server action. Re-validates everything.
app/actions/telemetry.ts Where a browser-side failure is reported. Validates every field.
proxy.ts                Refuses a POST shaped like a server action but carrying none.
components/             DropZone, PreviewPane, and one viewer per Preview kind.
```

## PDF

Rendered with pdf.js in the browser, so a PDF is never uploaded and the
deployment's body limit doesn't apply to it. Pages are rasterised only while
near the viewport and released again afterwards — a hundred-page document held
entirely as bitmaps is hundreds of megabytes, and only a page or two is ever on
screen.

pdf.js's standard fonts and CMaps are not bundled with the library; without them
documents using the fourteen base fonts render with missing text. They are
copied into `public/pdfjs/` by `scripts/copy-pdf-assets.mjs`, which `prebuild`
and `predev` run, along with the worker. They are copied rather than committed
so they cannot drift from the installed version.

Each rendered page also carries a transparent layer of positioned text from
pdf.js, so a page can be selected, copied and found with the browser's own
search, and read by a screen reader. The canvas is `aria-hidden` for that
reason — the words are already in the DOM, and announcing the bitmap too would
read the page twice.

The layer is laid out in CSS pixels, using the zoom alone rather than the
canvas's zoom × device-pixel-ratio backing scale. Mixing the two puts the
selection boxes at a fraction of the glyphs they belong to, which is invisible
until someone tries to select something.

Page positions are accumulated rather than multiplied. Every page was once
assumed to be the size of page 1 — which is what a viewer needs before it can
size the scroll region without parsing the whole document — while each canvas
was rasterised from its own viewport. A landscape page inside a portrait
report was therefore drawn landscape and displayed in a portrait box, squashed,
with its text layer sliding off its glyphs. Page 1's size is still the estimate,
but each page reports its real one as it comes into view and the layout
corrects itself; a correction above the viewport is compensated in the scroll
position so nothing jumps under the reader.

That arithmetic is also what the page box in the toolbar uses: typing a number
scrolls to where that page actually starts, which in a mixed-size document is
not a multiple of anything.

The **legacy** build is used deliberately: the default one calls
`Map.prototype.getOrInsertComputed`, which is new enough that rendering throws
on browsers still in common use.

## Images

Decoded by the browser, so an image never leaves the device and the body limit
does not apply. The bytes are carried to the viewer the way a PDF's are, and
wrapped in a blob URL there — one owner creating it and releasing it, because
the pane is remounted per file and a URL left behind holds its bytes for the
life of the tab. A spec fetches the old URL after opening another file and
requires it to fail.

Zoom is the PDF viewer's, from `lib/zoom.ts`: the same steps, the same fit rule
that never magnifies, the same `Fit` control. Someone who has zoomed a PDF here
should not have to learn a second set of controls.

**SVG is accepted, and only because of how it is rendered.** An SVG is a
document rather than a picture: it can carry script and reference remote
resources. Loaded through an `<img>` element the browser renders it in secure
static mode — no script runs, no external resource is fetched — which is what
makes it safe. It must never be inlined into the page instead. A fixture
carrying both a `<script>` and a remote `<image href>` pins that: neither fires.

That does mean `.svg` now opens as a picture rather than as highlighted XML
source, which is what it used to do. A file previewer showing a picture is the
likelier intent, so the extension moved from the text format to this one.

**HEIC is deliberately still unsupported.** No browser can decode it, so
supporting it would mean shipping a WebAssembly decoder to open a holiday
photo — the weight the client runtime exists to avoid. It stays an honest
"we can't open this".

There is no signature check. The equivalent of the PDF one would be a table of
magic bytes for eight formats that can only ever reject things, and the browser
already gives a definitive answer when it tries to decode — a file that is not
really a PNG fails there, along with every corrupt file, and the viewer says so
in one place.

`alt` is empty, on purpose. There is nothing true to say about an arbitrary
image someone has just opened, and a description invented here would be read as
fact by a screen reader. The region announces that this is an image and the
pane header names the file, which is everything actually known about it.

## Excel 97

`.xls` is not an old version of `.xlsx`; it is a different file that happens to
open in the same application — an OLE compound document of BIFF records rather
than a zip of XML. `exceljs` does not read it, so it has its own parser, in the
same child process under the same 8 s and 256 MB ceilings.

**The dependency is fetched from the vendor rather than from npm, deliberately.**
The `xlsx` package on npm has not moved since March 2022 and carries two
high-severity advisories whose fixes were never published there — the
maintained builds live only on SheetJS's own CDN. So `package.json` names the
tarball URL, and the lockfile pins its integrity hash. The cost is real and
worth stating: every build now needs `cdn.sheetjs.com` reachable, and if it is
not, the build fails rather than degrading. That both build hosts *can* reach
it was measured before the dependency was added, not assumed.

Routing is by signature rather than by name. These files are old enough that
many have been renamed along the way, and a pre-2007 workbook called `.xlsx`
used to fail with a parser complaining that a perfectly good file was not a
valid archive. Anything arriving as an OLE compound document goes to the older
parser whatever its extension says; a real `.xlsx` named `.xls` needs nothing,
because SheetJS reads both.

The archive guard is keyed on the same signature. It reads a zip's own
bookkeeping, so it has nothing to say about a file that is not a zip, and
running it on one rejected a valid workbook as malformed.

A password-protected `.xls` is only discovered by the parser. `lib/encrypted.ts`
recognises the OOXML mechanism — an OLE container holding an `EncryptedPackage`
stream — but BIFF locks a workbook with a FILEPASS record, which that check
cannot see. The parser's report is translated back into the same explanation
the modern format gets, so a locked file does not read as a broken one.

## Archives

A `.zip` opens as the folders it stands for: directories you can walk into, a
trail back out, and each row carrying its unpacked and packed size. A folder's
size is summed from what is under it, so "how much is in here" is answerable
without opening it.

A zip has no directories, only names with slashes in them, so the tree is an
agreement about how to read a flat list. `lib/archive-tree.ts` makes that
agreement explicit and holds one rule above the rest: **a segment is a label,
never a path component.** `../../etc/passwd` is a legal entry name, and it
shows as a folder called `..` containing a folder called `..` — which is both
what the file says and visibly odd, where a resolved path would be a quiet lie.

**A zip made on macOS is filtered.** Finder writes a parallel `__MACOSX/` tree
holding an AppleDouble file per real one — `__MACOSX/docs/._guide.md` beside
`docs/guide.md` — so an unfiltered listing shows every file twice, once real
and once as a few hundred bytes of resource fork, and the archive looks about
twice the size it is. Those and `.DS_Store` are hidden, and the count is shown
rather than the difference being left as a mystery.

The filter reaches the whole archive rather than the folder in front of you,
and shows full paths: someone typing a name is asking where it is, and "not in
this directory" would be true and useless.

**Nothing is decompressed.** A zip keeps an index of itself at the end of the
file, so listing one means reading the last 64 KiB to find that record and then
the directory it points at — a few kilobytes, whatever the archive weighs. That
is why the size cap here is 512 MB where a PDF's is 30: the compressed data is
never fetched, so a large archive costs no more than a small one.

The reader is the same walk `lib/zip-guard.ts` already used to refuse
decompression bombs, extended to collect names. Deliberately one function: a
listing that read the directory differently from the code deciding whether to
trust it would be two opinions about one file.

Two things this format invites, and what is done about them:

- **An entry name is untrusted text.** `../../etc/passwd` is a legal name in a
  zip. It is harmless here because nothing treats a name as a path — it is
  rendered into a table cell and never resolved, and a fixture carrying that
  name pins it.
- **Names are collected only up to the entry limit.** A zip may declare 65,534
  entries with 64 KiB names, which is gigabytes of strings from a small file.
  The sizes-only walk never had that exposure because it steps over names
  without reading them; the listing keeps that property by refusing to collect
  past the count the guard would reject anyway.

A file inside the archive opens by clicking it. That is the one place this
feature decompresses anything, and it changes what the safety argument rests
on: the listing trusts the archive's own bookkeeping precisely so nothing is
inflated, while opening an entry inflates exactly one, at a person's explicit
request.

So the ceiling is counted from the bytes that actually arrive rather than from
the size the archive declares — a zip may claim sixty-four bytes for something
that expands to two megabytes, and the declared figure is a claim by the same
file that would benefit from lying. A fixture with its central directory
patched to tell exactly that lie is what pins it. `DecompressionStream` does
the inflating, so there is no new dependency; "deflate-raw" rather than
"deflate", because a zip stores compressed data without a zlib wrapper.

Everything downstream is the registry's: a CSV inside an archive opens as the
same table a dropped CSV does, under the same size cap for its format.

That includes the server-parsed ones: a `.xlsx` inside an archive is extracted
in the browser and then uploaded, exactly as the same file would be if it had
been dropped on the page. This was refused at first, on the reasoning that
bytes arriving inside another file were not offered for sending — but the
container is not what is being chosen. Clicking `quarter.xlsx` in an archive
and dropping `quarter.xlsx` are the same request, and answering them
differently would make the rule depend on where a file happened to be rather
than on what it is. The pane says "converted on server" for that file, as it
does for any other, so where it was parsed is still on screen.

Office formats are zips too, and they keep opening as themselves: detection is
by extension, so only a file actually named `.zip` is listed.

## Syntax highlighting

Source files are coloured with Shiki, in the browser — a file is not uploaded
just to be highlighted. Around 90 extensions map to a grammar in
`lib/languages.ts`; anything without one still opens, plain.

Grammars are never bundled up front. Gzipped JavaScript over the wire, on a
production build, opening the named fixtures in order:

| | JS transferred |
| --- | --- |
| Initial page load | 161 KB |
| First highlighted file — `query.sql` (core + engine + one grammar) | +218 KB |
| `widget.tsx` after it (grammar only) | +172 KB |
| `query.sql` after `widget.tsx` instead (grammar only) | +23 KB |
| `server.log` — an extension with no grammar | +0 KB |
| `sales.csv` — no highlighting at all | +19 KB |

The files are named because three of those rows are properties of the file, not
of the app. **Between these two languages alone a grammar costs 23 KB or
172 KB** — SQL against TSX — so opening `widget.tsx` first costs +367 KB where
`query.sql` costs +218 KB, the same core and engine with a heavier grammar
behind it. Both orderings agree on the difference, which is what says the gap
is the grammar rather than the measurement.

An earlier version of this table gave a single number for "a grammar", which
reads as a fixed cost. There is no fixed cost, and 86 grammars are not bounded
by the two measured here.

Nothing is fetched for an extension that maps to no grammar, which is what the
+0 KB row is there to show.

Highlighting is a progressive enhancement: plain text paints first and is
replaced when the grammar arrives, so a file stays readable even if it never
does. Files over 300 KB are left plain.

Shiki's JavaScript regex engine is used rather than the Oniguruma one, which
would mean shipping a ~500 KB WebAssembly binary to colour a SQL file. It runs
in forgiving mode, costing some fidelity in corners of a few grammars.

Fenced code blocks inside Markdown are coloured the same way, upgraded in place
after the document renders. Only the contents of each `<code>` are replaced, so
a block gains colour without moving. A fence naming a language nothing has a
grammar for — or naming `text` — is left alone, and a document with no
recognised fence never loads the highlighter at all.

## Adding a format

1. Add an entry to `FORMATS` in `lib/formats.ts` with its extensions, size cap
   and runtime.
2. Add a parser to `lib/adapters/client.ts` or `lib/adapters/server.ts`, keyed by
   the new id, returning one of the existing `Preview` shapes.

That's it — detection, routing, the drop zone chips, size limits, the file
handlers the installed app registers with the operating system, and the viewer
all follow from the registry. Only a genuinely new *kind* of content needs a
new `Preview` variant and viewer, as PDF and images did.

## Landing pages

People do not search for "file preview" — they search for "open xlsx online" or
"view a docx without Word". `lib/landing.ts` carries a page for nine of the
eleven formats — the ones people name when they search — and
`app/[viewer]/page.tsx` prerenders them with their own titles, descriptions and
canonical URLs.

TSV and plain text have none, and that is a decision rather than a gap: TSV
shares the CSV viewer and is looked for as a spreadsheet, and nobody searches
for a plain-text viewer. Everything else does, including the two formats that
arrived most recently — "open xls online" and "see inside a zip" are both
searches made by someone holding a file their computer will not open, which is
the whole premise. `dynamicParams` is off, so an unlisted slug is a 404 rather than
a dynamic segment answering for every unknown path on the site.

The copy lives apart from `lib/formats.ts` deliberately: that registry describes
how files are parsed and is imported by both runtimes. A spec asserts every
landing page names a format the registry knows, so they cannot drift.

`app/sitemap.ts` and `app/robots.ts` are generated from the same list, and
`lib/site.ts` resolves the canonical origin — preferring Vercel's production
domain over the per-deployment hostname, so previews do not claim to be
canonical.

Each page also has its own link preview card, generated at build time by
`app/[viewer]/opengraph-image.tsx` from the same landing entry the page uses,
so `/excel-viewer` unfurls into a card that says Excel rather than one generic
image for all six. The second line comes from the format's `runtime`: an Excel
card says it is converted on the server, a PDF card says it is not — the
distinction the pages exist to make. `lib/og-card.tsx` holds the layout once,
because six cards drifting apart is how a set of pages stops looking like one
product.

The images are generated rather than committed so the wordmark and the palette
cannot drift from the site's own. They carry no `fontWeight`: satori's built-in
font ships a single weight, so declaring one renders identically and only
implies an effect it does not have — the hierarchy is size and colour. A real
bold would mean committing a font file, which is a lot of weight for a link
preview.

## What a search engine is told

Three things carry the same claims — the page metadata, the Open Graph card
and schema.org markup — so `lib/site.ts` holds the name and the one-line
description, and the other two derive from it. That is not tidiness: Google's
rule is that structured data must agree with the page it sits on, and markup
found disagreeing is a reason to discard the markup or distrust the site.

`lib/structured-data.ts` builds one `WebApplication` — the same one on every
page, because there is one application: it is called `file` and it lives at
the root. A landing page is a page *about* it, which its own title, canonical
URL and a two-step `BreadcrumbList` already say. Markup that gave each page
its own name and URL would describe nine applications and scatter across nine
entities what should collect under one. `featureList` comes from the format
registry, so a format added there is advertised by the same one-line change
and a format removed stops being advertised.

The home page additionally carries a `WebSite` node, and only the home page:
Google supports one site name per domain or subdomain and reads it from the
root. Without it the results named the site **Vercel** — derived from the
registrable domain, which belongs to the host rather than to this. An
`alternateName` is offered because `file` on its own is a common word, and a
search engine that judges it too generic to be a name needs somewhere else to
look.

Two fields are deliberately absent. There is no `aggregateRating` or `review`:
both would put stars in a search result and both would be invented, because
nobody has rated this. There is no `dateModified` either — a date that updates
on every deployment describes the build rather than the page, and is the
pattern that teaches a crawler to ignore the field. The same reasoning keeps
`lastModified` out of the sitemap.

`tests/structured-data.spec.ts` compares the markup against each page's own
title, description and canonical URL rather than merely asserting it is
present, and walks the parsed tree to prove no page has grown a rating. It
walks the tree rather than searching the text because the first version of
that check searched for "review" and would have failed everywhere: "preview"
contains it, and this product is called *file — preview any file in your
browser*.

## Several files at once

All three ways in — a drop, the picker, and a file the operating system hands
to the installed app — used to take the first file and say nothing about the
rest. Dropping three files and getting one preview reads as the site being
broken rather than as a limit.

They now arrive as a set, with a strip above the pane for choosing between
them. **Only the selected file is ever parsed**: dropping a dozen spreadsheets
to look at one of them would otherwise mean a dozen uploads. A spec asserts
that dropping two server-parsed files and a CSV produces exactly one request.

The strip is one tab stop with arrow keys inside, like the sheet tabs. Its
buttons are deliberately not disabled while a file opens — a browser moves
focus off a control that becomes disabled, which broke the keyboard path after
the first arrow press. The race that guarded against is handled in `open`
instead, where each call takes a ticket and discards its result if a later one
has started.

A drop carrying no file at all — which is what a folder delivers — says so
rather than doing nothing.

## What is remembered

Column widths, per sheet, for as long as the file is open. Widen a column, look
at another sheet, come back — it is still widened. Opening another file starts
fresh, because the pane is remounted per file.

That is the whole list, and it lives in component state rather than storage on
purpose: remembering widths across visits would mean keeping a record of which
files someone opened, which is not a trade worth making for a column width.

## Narrow screens

Nothing was designed below a desktop width until it was measured. At 390x844 —
the most common phone viewport — 328px of an 844px screen went on the title,
the description and the drop target before any of the file the user came to
read, a PDF page rendered 620px wide inside a 390px window with nothing to say
the rest was reachable, and a long Markdown document had no height cap at all,
so the pane grew past the viewport and scrolled the filename off the top.

Three rules came out of that:

- **One scroll region rule, in `.viewer-scroller`.** The four viewers used to
  disagree — two capped at `70vh`, two had no cap — and now share one. It is
  `dvh`, not `vh`: a phone's URL bar retracts as you scroll and `vh` stays
  pinned to the tall viewport, so a `vh`-sized scroller resizes underneath the
  finger scrolling it.
- **A PDF fits the width it has.** Zoom is a number the user picked or, by
  default, whatever fits. Fitting never magnifies — it only shrinks a page too
  wide for the window — so nothing changes on a desktop, where a page already
  fits at 100%.
- **The column resize handle stops taking pointer events on a coarse pointer.**
  It is an 8px strip carrying `touch-action: none` down the right edge of every
  column header, so on a phone it swallowed any scroll that started near a
  column border. It stays in the DOM and stays focusable: the keyboard path is
  untouched, which is what a tablet with a keyboard needs.

Below `sm` the drop zone stops describing a drag. A phone has no such gesture,
and naming it next to the button that is the only way in is worse than saying
nothing.

## Installing it

`app/manifest.ts` makes the site installable, and `public/sw.js` makes it work
with no connection. That is worth more here than it is for most sites: every
format except Excel and Word is parsed in the tab and never uploaded, so there
is no round-trip to lose — what was missing was the shell.

The worker is **network-first for everything**, with the cache used only as a
fallback. The usual arrangement, cache-first for static assets, is faster and
is also the easiest way to ship a bug that outlives its fix: a stale entry gets
served forever, and "clear your cache" does not reach someone who installed the
app rather than bookmarking it. Nothing is precached either, so there is no
hand-written inventory of build artefacts to go stale — offline therefore works
from the second visit, and a PDF opens offline once pdf.js's worker and fonts
have been fetched at least once.

Only same-origin successful GETs are cached, which excludes the server action
by construction. A spec asserts the cache holds nothing derived from a user's
file, because a cache quietly retaining document content would break the
privacy split in the least visible way possible.

Excel and Word need a connection, and offline they say so rather than failing
with the generic parser message, which would read as the app being broken.

`file_handlers` in the manifest registers the app with the operating system, so
a double-clicked spreadsheet can open here. The accept map is derived from
`lib/formats.ts` the same way `ACCEPT_ATTRIBUTE` is — adding a format registers
it with the OS by the same one-line change. It is Chromium-only and only once
installed; nothing depends on it.

## The mark

Three colours and one shape, in `lib/mark.tsx`. Every image the project shows
is drawn from it rather than exported from a design tool: the touch icon, the
two PWA icons, the six Open Graph cards and the GitHub banner. None of them is
a committed PNG, so a change to the mark reaches all of them at once instead of
reaching whichever four someone remembers.

Two copies of the accent cannot import it — `app/icon.svg` is a static file and
`app/globals.css` is a stylesheet — so they are covered the other way round:
`tests/banner.spec.ts` reads both and fails if either has drifted from the
module.

**The GitHub banner** is at `/github-banner.png`, rendered at build time from
the same mark. GitHub does not fetch it; a social preview has to be uploaded by
hand under Settings → General → Social preview, which is why it is served at a
URL ending in `.png` and why CI publishes it as an artifact on every run — the
current one is a download away without building anything.

It is the one image with type in it, so it is the one image that needs a font
file: satori's built-in face ships a single weight, and the wordmark is set in
Newsreader SemiBold. The file is `lib/fonts/Newsreader-SemiBold.ttf`, under the
SIL Open Font License, with the licence beside it. Its cap height is measured
from the ink of a rendered `F` rather than taken from the font's own
`sCapHeight`, which for this face says 0.67 em and disagrees with what it
draws.

The banner is checked as a picture, not as a status code: the spec reads the
PNG back, decodes it in the browser and measures the layout — that the field is
the accent edge to edge, that the fold is present, that the lockup is centred
both ways, and that a gap separates the mark from the wordmark. An
`ImageResponse` returning the wrong thing is still a 200.

## Accessibility

Every viewer is audited with axe against WCAG A and AA, in both colour schemes,
as part of the suite. The first run found three real failures: an unlabelled
file input, scroll regions no keyboard could reach, and contrast — the primary
button at 2.66:1 in dark mode, and syntax tokens at 3.42:1 and 4.41:1 against
the required 4.5:1.

Contrast is why the high-contrast Shiki themes are used and why the accent
carries its own foreground token: white on the dark scheme's accent does not
pass, so the text flips instead.

The same sweep runs at a phone width, which is not redundant: width changes
what axe can see. Its first run found a code block inside a rendered document
scrolling sideways with no way to focus it — invisible to the desktop sweep,
because at that width the same block fits and is not a scroll region at all.
WCAG 2.2 AA is included for its target-size rule, which only says anything
where the controls are tightest.

Automated rules cannot judge whether a control can actually be operated, so
keyboard paths are covered separately: sheet tabs are one tab stop with arrow
keys inside, column resize handles take arrow keys and Enter for auto-fit, and
scroll regions are focusable so they can be scrolled without a pointer.

## What is measured

Two things, and it is worth being precise about both, because a site whose
claim is "your file never leaves your device" has to be careful what it does
send.

**Traffic**, through Vercel's own analytics. Cookieless and served from this
origin, so no visitor data crosses to another domain and there is nothing to
put a consent banner in front of — which here would be self-defeating. It
renders on production deployments only, so a preview does not pollute the
numbers and local development sends nothing. The cost of that gate is that the
test suite never sees it render.

**Failures**, as one structured line per failed open:

```
file.failure format=xlsx runtime=server phase=parse error=TypeError size=<4MB
```

Three things are deliberately absent, and specs assert their absence:

- **The filename.** Often the most sensitive part of a document —
  `redundancies-final.xlsx` says plenty without being opened.
- **The error message.** Parser errors quote file contents, which is exactly
  why the message shown to the user is generic; logging what we refuse to
  display would be perverse.
- **The exact size.** Weakly identifying across reports, and a band answers
  every question worth asking. The band is computed **on the client**, before
  anything is sent — an earlier version sent the byte count and banded it on
  arrival, which meant the precise size had already left the device. A spec
  caught that.

The same report also goes out as an analytics custom event, through the
cookieless client already here for traffic — no second vendor, no new
dependency, and the payload built from the same type, so the three exclusions
above cannot be worked around by the second route. The line is written first
and unconditionally: it is the record that survives a plan without custom
events, an unreachable vendor, or any other reason the second half might
quietly do nothing.

That second route exists because the first was not enough. During a release in
which no Office file could be opened at all, the line was being written the
whole time and helped nobody — the diagnosis came from driving a browser at
production. A log that only a dashboard visit reveals is an archive rather than
observability.

A client-parsed file therefore still touches the network exactly never when it
opens, and sends this one line when it does not. Every field of it is validated
on arrival rather than trusted: the action is reachable by anyone and its
output goes into a log, so an unchecked field is a way to write arbitrary text
there — including lines that impersonate other entries.

## Safety notes

- Parser HTML output (Markdown, Word) goes through DOMPurify **in the browser**,
  before it reaches `dangerouslySetInnerHTML`. A server parse returns
  `kind: "unsafe-html"`, which no viewer accepts, so the only way to render it
  is through `sanitizeServerDocument` — see below.
- Relative link and image targets are stripped by the same sanitizer pass
  (`lib/document-html.ts`). A previewed document isn't hosted anywhere, so a
  relative href resolves against *our* origin — it navigates away from the
  preview, loses the open file, and lets a document make this site appear to
  offer whatever it names. Absolute `http(s)`, `mailto:` and `tel:` links, and
  same-document anchors, are left alone.
- Headings are given ids by that same pass, using GitHub's slug rule so a table
  of contents written against GitHub's rendering still works. Repeated headings
  take a numeric suffix in document order, and letters are matched by Unicode
  property rather than `a-z` — "Şubat Özeti" becomes `şubat-özeti` instead of
  collapsing to nothing.
- A password-protected file is identified before any parser runs and told apart
  from a broken one. They are different problems: a corrupt file is nothing the
  user can act on, while a locked file is *fine* and they very likely know the
  password — telling them it might be corrupt sends them away from something
  they could have fixed in seconds. An encrypted Office file is not a zip at
  all but an OLE compound file holding an `EncryptedPackage` stream, so both
  markers are required; the signature alone would also match a genuine
  pre-2007 `.xls` wearing the wrong extension, which falls through to the
  ordinary message instead. The message says why there is no password box: for
  Excel and Word it would have to travel to the server with the file.
- The server action re-detects the format and re-checks the size; the filename
  and MIME type from the client are treated as untrusted.
- Parser errors are logged server-side and replaced with a generic message,
  since they can quote file contents.
- **Server-parsed** spreadsheets are capped at 2,000 rows and 200 columns per
  sheet, with a notice when truncation happens. The cap bounds what a parser
  builds inside a request, next to the memory ceiling and the timeout.
- **Browser-parsed** sheets have no row cap, because there is nothing there for
  one to protect: the file was never uploaded, no instance is at risk, and
  papaparse has already produced every row before our code sees it — so cutting
  the array cost the rows without saving the memory. A 50,000-row CSV shows
  50,000 rows. What keeps that affordable is the viewer, which mounts only the
  rows in view and sizes columns from a sample rather than from every cell.
- A column sorts from its header — ascending, descending, then back to the
  file's own order, which is why a third click exists. Sorting is a view: the
  rows are never reordered, so clearing it is exact, and a sorted row keeps the
  number it has in the file so the view can still be compared against the
  original. Blanks sink in both directions, numbers compare as numbers, and
  text compares by locale. On a truncated server-parsed sheet the sort says
  what it covered, because the largest value among the first 2,000 rows is not
  the largest in the file.
- Because only the mounted rows exist, the browser's own Ctrl+F searches a
  window onto the file rather than the file. The sheet viewer therefore has its
  own find, which scans every cell and scrolls a match into view even when its
  row has not been rendered yet. The grid reports its real row count to
  assistive technology (`aria-rowcount`, and a real `aria-rowindex` per row)
  rather than the number that happens to be mounted.
- Office formats are zip archives, so `lib/zip-guard.ts` reads the central
  directory — the archive's own record of each entry's compressed and expanded
  size — and refuses implausible expansion **before** a parser allocates
  anything. Real fixtures peak around 9x; the limit is 200x.
- `lib/concurrency.ts` caps concurrent parses per instance and sheds the excess
  rather than queueing it. This protects one instance under load; it is not
  rate limiting, because the counter lives in one process — more instances
  simply means proportionally more concurrent parses.
- A `multipart/form-data` POST to a page path is decoded by the framework as a
  server action submission, and answered with a 500 when there is no action to
  find — a server error anyone could provoke with one `curl`, in the same log
  that failures are supposed to be visible in. `proxy.ts` refuses those
  with a 405 before decoding is attempted. It keys on the `Next-Action` header
  that a genuine call carries, so a `<form action={…}>` posting without
  JavaScript would be refused by it; there is no such form here, and adding one
  means teaching this check about it.
- **Rate limiting is enforced at the edge, not in this codebase.** A firewall
  rule on the deployment refuses more than **30 POST requests per minute from
  one IP address**, before the request reaches any code here. That covers both
  things a caller can reach: uploading a file, and reporting a client-side
  failure.

  They share one counter, which is not the design this deserves — a conversion
  is expensive and rare, a failure report is cheap and bursty, and one number
  is wrong for one of them. The account's plan allows a single custom rule, and
  a shared limit was judged better than leaving the second endpoint open. The
  counter is keyed by IP, so a burst of failure reports can only spend the same
  client's own upload budget, never anyone else's.

  Nothing in this repository configures the rule and no test can reach it: the
  suite drives a local server the firewall never sees. It is verified against
  the deployment by `scripts/verify-rate-limit.sh`, or from the **Verify
  deployment** workflow, which asserts that a burst is refused, that ordinary
  browsing is not, and that the refusal lifts when the window passes.

  Because the refusal happens in front of the application, the server cannot
  report it — the browser sees a rejected request that is indistinguishable
  from having no network. `components/FileWorkbench.tsx` tells the two apart
  by asking for a status directly, so a refused upload says to wait a minute
  rather than blaming the connection.
- The parsers are marked **external** and referenced from traced code, and both
  halves are load-bearing. External means "left on disk as files" rather than
  compiled into a server chunk — and a chunk is invisible to the child process,
  which resolves them from `node_modules` at runtime. Being referenced is what
  makes the tracer include them at all: the child is spawned by path, so the
  bundler never reads it, and the only mentions of `exceljs`, `mammoth` and
  `xlsx` were inside a file nothing analysed. The deployment shipped the child
  and none of its parsers, every Office upload failed, and every local test
  passed. `tests/tracing.spec.ts` now reads the build's own manifest, because
  the thing to check is the artefact rather than a server that happens to have
  `node_modules` beside it.
- A parser that could not be **started** is reported as our failure, not as a
  problem with the file. They are opposite claims, and collapsing them is not
  hypothetical: the deployment check found production telling people a
  perfectly good workbook might be corrupt, because a child process that never
  ran and a parser that read a file and refused it arrived at the same message.
- Office parsing runs in a **process of its own** (`lib/parse-runner.ts`) with
  two budgets it cannot exceed: 8 s of wall clock and 256 MB of heap. A
  document that runs away is stopped rather than abandoned, and the user is
  told which limit it met.
- It is a process rather than a thread, and that was decided by measurement.
  `exceljs` and `mammoth` do enough synchronous work to block the event loop,
  so a `Promise.race` would return a response while the parse carried on
  holding memory and a concurrency slot — which is why no timeout existed
  until there was somewhere to put the work that could be killed. A thread
  could do the timeout: `terminate()` stops a worker running a loop that never
  yields in 4 ms. A thread **cannot** bound memory: `resourceLimits` is
  accepted, reported back correctly, and ignored — with
  `maxOldGenerationSizeMb: 16` the worker's heap reached 2,217 MB, 138x the
  stated limit, and was still running. A process started with
  `--max-old-space-size` genuinely dies at its ceiling, in 662 ms, on
  `SIGABRT`, with V8's own message on stderr — which is what makes a memory
  kill identifiable rather than just another crash.
- The cost was measured before choosing: `spawn` is about 56 ms more than a
  thread, and a real `report.xlsx` goes end to end — spawn, module load and
  parse — in **274 ms**. The largest fixture here, a 3 MB workbook at the
  100,000-cell budget, completes in about 2.9 s inside the 256 MB ceiling.
- All of those numbers come from a development container with 16 GB and no
  cgroup limit. On a serverless platform the function has its own memory budget
  that this child draws from, so the ceiling is a share of a share.
- On the deployment itself, measured from a browser rather than reasoned about:
  a 6.9 KB workbook opens in **935 ms** on the first upload of a run and a
  `.xls` in **326 ms** on the second — end to end, including the request, the
  spawn, the module load and the parse. "First of a run" is not the same as a
  cold instance, which cannot be forced from outside, so the first figure is an
  upper bound on a warm one rather than a measurement of a cold one.
- Server-parsed formats are capped at 4 MB because the deployment rejects
  larger request bodies at its edge, before any of this code runs. Raising a
  cap past that ceiling **fails the build** rather than shipping a limit the
  platform will silently override. Oversized files are caught in the browser so
  the user gets our message instead of a bare 413 — the upload is never
  attempted.

## Sanitizing happens in the browser, and the types say so

Word's HTML used to be sanitized on the server, in the same function that
parsed the document. It read well — one policy, applied once, shared with
Markdown — and it carried jsdom into a serverless function, where it broke
Word in production for months. The section below has that story.

So the pass moved to the tab. `parseOnServer` now returns mammoth's HTML
exactly as mammoth wrote it, and `FileWorkbench` cleans it on arrival with the
same `sanitizeDocumentHtml` Markdown already used. One policy, applied once,
still shared — on the side that has a DOM already.

What makes that safe is not a comment. The server returns a different shape:

```ts
export type ServerPreview =
  | { kind: "sheet"; sheets: Sheet[] }
  | { kind: "unsafe-html"; html: string };
```

`HtmlViewer` accepts `kind: "html"` and nothing else, and the only thing that
turns one into the other is `sanitizeServerDocument`. Forgetting to sanitize is
not an omission that quietly renders; it is a build failure.

Two things follow from the move. The deployment no longer contains jsdom at
all, so `ERR_REQUIRE_ESM` cannot return on a runtime downgrade —
`tests/tracing.spec.ts` asserts its absence against the build's own trace
manifest, next to the assertions that the parsers *are* present. And the
serverless function is smaller, because the heaviest dependency in it was a
DOM implementation shipped to clean a few kilobytes of HTML.

## The Node version is declared, not inherited

`package.json` asks for Node `22.x`, and it is written as a major rather than
as the range the tree actually needs — `>=22.12.0` — because the platform
reads the major and ignores the range. The first attempt used the range, the
deployment kept the Node it already had, and Word kept failing.

The number behind it: `require()` of an ES module became possible in Node
22.12, backported to 20.19. Below that line a CommonJS package requiring an
ESM one throws `ERR_REQUIRE_ESM`. `html-encoding-sniffer` states the same
requirement itself — `^20.19.0 || ^22.12.0 || >=24.0.0` — which is the
clearest evidence that the deployment was running outside it.

That is not hypothetical here. `isomorphic-dompurify` pulls in jsdom, jsdom
pulls in `html-encoding-sniffer`, and that package — CommonJS — requires
`@exodus/bytes`, which ships ESM. On a modern Node this resolves silently. On
an older one it throws, the Word parser fails, and the browser is told the
document may be corrupt.

**Word was the only format affected, and that is the clue that identified it.**
It is the only server-parsed format that reaches the sanitiser: Excel never
touches it, and Markdown is sanitised in the browser. So Excel kept working
and Word did not, for months, because nothing checked Word on the deployment
until `tests-deployment/word.spec.ts` was added — and it failed on its first
run.

The chain itself is gone now: with the sanitizer in the browser, nothing on the
server requires `@exodus/bytes`, or jsdom, or a DOM at all. The declared Node
version stays anyway. CI and the deployment agreeing on a runtime is worth
having on its own — the whole bug was the two of them disagreeing.

Declaring the floor here rather than leaving it to the platform's default is
the point. A deployment inherits whatever Node its host happens to select, and
the difference between that and what CI runs is invisible until something in
the dependency tree depends on it.

## Dependencies and advisories

`scripts/audit.mjs` is the gate, and CI runs it on every pull request. It
fails on any high or critical advisory except the ones listed in it by
identifier, each carrying the reason it was accepted — and it fails just as
loudly when an exception stops being reported, because that means the
advisory was fixed and the exception outlived it.

It replaced `npm audit --audit-level=high`, which had gone permanently red.
A high-severity advisory landed against `unzipper`, which reaches this tree
through `exceljs`, and npm's only remedy is `exceljs@1.7.0` — three majors
back, for the parser this project leans on hardest. A check that always fails
carries as much information as one that always passes.

One advisory is accepted today: `GHSA-2756-j7rr-9464`, Zip Slip in `unzipper`.
It applies when extracted entries are written to disk, and `lib/parse-child.mjs`
calls `workbook.xlsx.load(bytes)` — parsed in memory, never extracted to a
path. That was checked at the call site rather than assumed.

`xlsx` is installed from a tarball URL and the advisory database keys on
registry versions, so npm audit has nothing to say about it either way. Its
silence there is not evidence of anything.

## Development

```bash
npm install
npm run dev        # http://localhost:3000
npm run build
npm run typecheck
npm test           # the full Playwright suite, against a production build
```

CI runs typecheck and the full suite on every pull request. The Chromium
Playwright drives is cached between runs, keyed on the resolved Playwright
version rather than the lockfile — the lockfile changes whenever any dependency
does, which would discard a browser that is still correct. There are no
`restore-keys`: a near-miss would restore a browser the installed Playwright
cannot drive.

Note that `playwright install --with-deps` also installs system libraries, and
those live outside the cached directory, so the cache-hit path still runs
`playwright install-deps`.

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS v4.

[CONTRIBUTING.md](CONTRIBUTING.md) covers the conventions that are not visible
from the code: that fixtures are generated rather than committed, what a new
format costs, and which constraints on the format registry the build enforces.

## License

MIT — see [LICENSE](LICENSE).

One bundled file is under a different licence: `lib/fonts/Newsreader-SemiBold.ttf`
is Newsreader, under the SIL Open Font License 1.1 — see
[`lib/fonts/Newsreader-OFL.txt`](lib/fonts/Newsreader-OFL.txt).
