import sanitizeHtml from "sanitize-html";

const ALLOWED_NOTICE_TAGS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "blockquote",
  "pre",
  "code",
  "ul",
  "ol",
  "li",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "a",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "colgroup",
  "col",
];

const NOTICE_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: ALLOWED_NOTICE_TAGS,
  disallowedTagsMode: "discard",
  allowedAttributes: {
    a: ["href", "target", "rel"],
    th: ["colspan", "rowspan"],
    td: ["colspan", "rowspan"],
    col: ["span"],
    code: ["class"],
  },
  allowedClasses: {
    code: [/^language-[a-z0-9_-]{1,32}$/i],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: {
    a: ["http", "https", "mailto"],
  },
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  transformTags: {
    a: (tagName, attribs) => {
      const nextAttribs: sanitizeHtml.Attributes = {};
      if (attribs.href) {
        nextAttribs.href = attribs.href;
        nextAttribs.rel = "noopener noreferrer";
        if (attribs.target === "_blank") {
          nextAttribs.target = "_blank";
        }
      }
      return { tagName, attribs: nextAttribs };
    },
  },
};

/**
 * Sanitizes rich-text Notice HTML against a strict allowlist before persisting to PostgreSQL.
 * Strips `<script>`, `<iframe>`, `on*` event attributes, `javascript:`/`data:` URLs, and arbitrary
 * styling while preserving headings, lists, emphasis, links, code blocks, and tables.
 */
export function sanitizeNoticeHtml(dirtyHtml: string): string {
  return sanitizeHtml(dirtyHtml, NOTICE_SANITIZE_OPTIONS).trim();
}

/**
 * Strips all HTML tags to extract normalized plain text (for non-empty checks or excerpts).
 */
export function extractNoticePlainText(html: string): string {
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).replace(/\s+/g, " ").trim();
}
