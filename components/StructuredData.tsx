import type { JsonLd } from "@/lib/structured-data";

/**
 * Renders JSON-LD into the page.
 *
 * A script tag is the only way to carry this: it is markup for a crawler, not
 * content for a reader, and `type="application/ld+json"` is what keeps the
 * browser from executing it.
 *
 * `</script>` inside a JSON string would end the tag early and leave the rest
 * of the document parsed as HTML, so the one character that can do that is
 * escaped. Every value here is a constant from this repository, which is why
 * this is a precaution rather than a fix — and precisely why it is cheap
 * enough to keep.
 */
export default function StructuredData({ schema }: { schema: JsonLd }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{
        __html: JSON.stringify(schema).replace(/</g, "\\u003c"),
      }}
    />
  );
}
