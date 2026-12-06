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

const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const MAX_TABLE_SPAN = 20;

function normalizeSafeHref(rawHref: string | undefined): string | null {
  if (!rawHref) return null;
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith("//")) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_LINK_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function clampTableSpan(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const num = Number.parseInt(raw, 10);
  if (!Number.isInteger(num) || num < 1) return undefined;
  return String(Math.min(num, MAX_TABLE_SPAN));
}

function transformTableCell(
  tagName: string,
  attribs: sanitizeHtml.Attributes,
): { tagName: string; attribs: sanitizeHtml.Attributes } {
  const nextAttribs: sanitizeHtml.Attributes = {};
  const colspan = clampTableSpan(attribs.colspan);
  const rowspan = clampTableSpan(attribs.rowspan);
  if (colspan) nextAttribs.colspan = colspan;
  if (rowspan) nextAttribs.rowspan = rowspan;
  return { tagName, attribs: nextAttribs };
}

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
      const safeHref = normalizeSafeHref(attribs.href);
      if (!safeHref) {
        return { tagName, attribs: {} };
      }
      const nextAttribs: sanitizeHtml.Attributes = {
        href: safeHref,
        rel: "noopener noreferrer",
      };
      if (attribs.target === "_blank") {
        nextAttribs.target = "_blank";
      }
      return { tagName, attribs: nextAttribs };
    },
    th: transformTableCell,
    td: transformTableCell,
    col: (tagName, attribs) => {
      const nextAttribs: sanitizeHtml.Attributes = {};
      const span = clampTableSpan(attribs.span);
      if (span) nextAttribs.span = span;
      return { tagName, attribs: nextAttribs };
    },
  },
};

function decodeBasicHtmlEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (match, hex, dec, named) => {
    if (hex) {
      const codePoint = Number.parseInt(hex, 16);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }
    if (dec) {
      const codePoint = Number.parseInt(dec, 10);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }
    switch (named?.toLowerCase()) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      case "nbsp":
        return " ";
      default:
        return match;
    }
  });
}

/**
 * Sanitizes rich-text Notice HTML against a strict allowlist before persisting to PostgreSQL.
 * Strips `<script>`, `<iframe>`, `on*` event attributes, `javascript:`/`data:`/`//` URLs, and
 * arbitrary styling while preserving headings, lists, emphasis, safe links, code blocks, and tables.
 */
export function sanitizeNoticeHtml(dirtyHtml: string): string {
  return sanitizeHtml(dirtyHtml, NOTICE_SANITIZE_OPTIONS).trim();
}

/**
 * Strips all HTML tags, inserts word boundaries between block elements, and decodes HTML entities
 * to produce clean plain text (for non-empty checks and inbox excerpts).
 */
export function extractNoticePlainText(html: string): string {
  const spacedBlocks = html.replace(
    /<\/(?:p|div|h[1-6]|li|tr|td|th|blockquote|pre|section|article)>|<br\s*\/?>/gi,
    " ",
  );
  const stripped = sanitizeHtml(spacedBlocks, { allowedTags: [], allowedAttributes: {} });
  return decodeBasicHtmlEntities(stripped).replace(/\s+/g, " ").trim();
}
