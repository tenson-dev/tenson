export interface RichTextMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface RichTextNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: RichTextNode[];
  marks?: RichTextMark[];
  text?: string;
}

export interface RichTextDoc {
  type: "doc";
  content?: RichTextNode[];
}

export const EMPTY_RICH_TEXT_DOC: RichTextDoc = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

export const RICH_TEXT_LIMITS = {
  MAX_DEPTH: 20,
  MAX_NODES: 2_000,
  MAX_TEXT_CHARS: 100_000,
  MAX_TABLE_SPAN: 20,
} as const;

const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const TEXT_ALIGNMENTS = new Set(["left", "center", "right", "justify"]);
const CODE_LANGUAGE_PATTERN = /^[a-z0-9_-]{1,32}$/i;

const CONTAINER_ONLY_NODES = new Set([
  "bulletList",
  "taskList",
  "listItem",
  "blockquote",
  "table",
  "tableRow",
]);

const LEAF_NO_ATTR_NODES = new Set(["horizontalRule", "hardBreak"]);
const SIMPLE_MARKS = new Set(["bold", "italic", "underline", "strike", "code"]);

const BLOCK_SEPARATOR_NODES = new Set([
  "paragraph",
  "heading",
  "listItem",
  "taskItem",
  "blockquote",
  "codeBlock",
  "tableRow",
  "tableHeader",
  "tableCell",
  "hardBreak",
]);

export class RichTextValidationError extends Error {
  constructor(
    readonly messageKey: ValidationKey,
    readonly messageParams?: MessageParams,
  ) {
    super(messageKey);
    this.name = "RichTextValidationError";
  }
}

export function normalizeSafeRichTextUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("//")) return null;
  const parsed = URL.parse(trimmed);
  if (!parsed || !ALLOWED_LINK_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }
  return parsed.toString();
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeTextAlignment(raw: unknown): string | undefined {
  return typeof raw === "string" && TEXT_ALIGNMENTS.has(raw) ? raw : undefined;
}

function clampSpan(raw: unknown): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  const num =
    typeof raw === "number" ? raw : typeof raw === "string" ? Number.parseInt(raw, 10) : Number.NaN;
  if (!Number.isInteger(num) || num < 1) {
    return undefined;
  }
  return Math.min(num, RICH_TEXT_LIMITS.MAX_TABLE_SPAN);
}

interface ValidationCounters {
  nodeCount: number;
  textChars: number;
}

function sanitizeMarks(rawMarks: unknown): RichTextMark[] | undefined {
  if (rawMarks === undefined) return undefined;
  if (!Array.isArray(rawMarks)) {
    throw new RichTextValidationError("validation.richMarksArray");
  }

  const sanitized: RichTextMark[] = [];
  for (const rawMark of rawMarks) {
    if (!isPlainRecord(rawMark) || typeof rawMark.type !== "string") {
      throw new RichTextValidationError("validation.richMarkInvalid");
    }

    if (SIMPLE_MARKS.has(rawMark.type)) {
      sanitized.push({ type: rawMark.type });
      continue;
    }

    if (rawMark.type === "link") {
      const attrs = isPlainRecord(rawMark.attrs) ? rawMark.attrs : null;
      const safeHref = normalizeSafeRichTextUrl(attrs?.href);
      if (!safeHref) {
        throw new RichTextValidationError("validation.richLinkProtocol");
      }
      const nextAttrs: Record<string, unknown> = {
        href: safeHref,
        rel: "noopener noreferrer",
      };
      if (attrs?.target === "_blank") {
        nextAttrs.target = "_blank";
      }
      sanitized.push({ type: "link", attrs: nextAttrs });
      continue;
    }

    throw new RichTextValidationError("validation.richMarkUnsupported", { type: rawMark.type });
  }

  return sanitized.length > 0 ? sanitized : undefined;
}

function sanitizeNode(raw: unknown, depth: number, counters: ValidationCounters): RichTextNode {
  if (depth > RICH_TEXT_LIMITS.MAX_DEPTH) {
    throw new RichTextValidationError("validation.richDepthLimit");
  }
  counters.nodeCount += 1;
  if (counters.nodeCount > RICH_TEXT_LIMITS.MAX_NODES) {
    throw new RichTextValidationError("validation.richNodeLimit");
  }

  if (!isPlainRecord(raw) || typeof raw.type !== "string") {
    throw new RichTextValidationError("validation.richNodeInvalid");
  }

  const { type } = raw;

  if (type === "text") {
    if (typeof raw.text !== "string") {
      throw new RichTextValidationError("validation.richTextNodeRequired");
    }
    counters.textChars += raw.text.length;
    if (counters.textChars > RICH_TEXT_LIMITS.MAX_TEXT_CHARS) {
      throw new RichTextValidationError("validation.richTextLimit");
    }
    const marks = sanitizeMarks(raw.marks);
    return {
      type: "text",
      text: raw.text,
      ...(marks ? { marks } : {}),
    };
  }

  if (LEAF_NO_ATTR_NODES.has(type)) {
    return { type };
  }

  const sanitizeChildren = (): RichTextNode[] | undefined => {
    if (raw.content === undefined) return undefined;
    if (!Array.isArray(raw.content)) {
      throw new RichTextValidationError("validation.richNodeContentArray", { type });
    }
    return raw.content.map((child) => sanitizeNode(child, depth + 1, counters));
  };

  const attrs = isPlainRecord(raw.attrs) ? raw.attrs : undefined;

  if (type === "paragraph" || CONTAINER_ONLY_NODES.has(type)) {
    const textAlign = type === "paragraph" ? sanitizeTextAlignment(attrs?.textAlign) : undefined;
    const content = sanitizeChildren();
    return {
      type,
      ...(textAlign ? { attrs: { textAlign } } : {}),
      ...(content ? { content } : {}),
    };
  }

  if (type === "taskItem") {
    const checked = attrs?.checked;
    const content = sanitizeChildren();
    return {
      type,
      ...(typeof checked === "boolean" ? { attrs: { checked } } : {}),
      ...(content ? { content } : {}),
    };
  }

  if (type === "heading") {
    const rawLevel = attrs?.level ?? 2;
    if (
      typeof rawLevel !== "number" ||
      !Number.isInteger(rawLevel) ||
      rawLevel < 1 ||
      rawLevel > 6
    ) {
      throw new RichTextValidationError("validation.richHeadingLevel");
    }
    const textAlign = sanitizeTextAlignment(attrs?.textAlign);
    const content = sanitizeChildren();
    return {
      type: "heading",
      attrs: { level: rawLevel, ...(textAlign ? { textAlign } : {}) },
      ...(content ? { content } : {}),
    };
  }

  if (type === "orderedList") {
    const rawStart = attrs?.start;
    const nextAttrs: Record<string, unknown> = {};
    if (rawStart !== undefined && rawStart !== null) {
      if (
        typeof rawStart !== "number" ||
        !Number.isInteger(rawStart) ||
        rawStart < 1 ||
        rawStart > 9999
      ) {
        throw new RichTextValidationError("validation.richOrderedListStart");
      }
      if (rawStart !== 1) {
        nextAttrs.start = rawStart;
      }
    }
    const content = sanitizeChildren();
    return {
      type: "orderedList",
      ...(Object.keys(nextAttrs).length > 0 ? { attrs: nextAttrs } : {}),
      ...(content ? { content } : {}),
    };
  }

  if (type === "codeBlock") {
    const rawLanguage = attrs?.language;
    const nextAttrs: Record<string, unknown> = {};
    if (typeof rawLanguage === "string" && rawLanguage.trim().length > 0) {
      const trimmedLang = rawLanguage.trim();
      if (CODE_LANGUAGE_PATTERN.test(trimmedLang)) {
        nextAttrs.language = trimmedLang;
      }
    }
    const content = sanitizeChildren();
    return {
      type: "codeBlock",
      ...(Object.keys(nextAttrs).length > 0 ? { attrs: nextAttrs } : {}),
      ...(content ? { content } : {}),
    };
  }

  if (type === "tableHeader" || type === "tableCell") {
    const nextAttrs: Record<string, unknown> = {};
    const colspan = clampSpan(attrs?.colspan);
    const rowspan = clampSpan(attrs?.rowspan);
    if (colspan && colspan > 1) nextAttrs.colspan = colspan;
    if (rowspan && rowspan > 1) nextAttrs.rowspan = rowspan;
    const colwidth = attrs?.colwidth;
    // A merged cell stores one width per covered column; zero denotes an unset width.
    if (
      Array.isArray(colwidth) &&
      colwidth.length === (colspan ?? 1) &&
      colwidth.every(
        (width: unknown) => typeof width === "number" && Number.isSafeInteger(width) && width >= 0,
      )
    ) {
      nextAttrs.colwidth = colwidth;
    }
    const content = sanitizeChildren();
    return {
      type,
      ...(Object.keys(nextAttrs).length > 0 ? { attrs: nextAttrs } : {}),
      ...(content ? { content } : {}),
    };
  }

  throw new RichTextValidationError("validation.richNodeUnsupported", { type });
}

/**
 * Validates and sanitizes a Tiptap / ProseMirror JSON document against a strict node/mark/attribute
 * allowlist. Rejects disallowed node/mark types, unsafe link protocols, and oversized/deep ASTs
 * while stripping unknown attributes (such as injected event handlers or styles).
 */
export function validateAndSanitizeRichTextDoc(input: unknown): RichTextDoc {
  if (!isPlainRecord(input) || input.type !== "doc") {
    throw new RichTextValidationError("validation.richDocumentInvalid");
  }

  const counters: ValidationCounters = { nodeCount: 1, textChars: 0 };

  if (input.content === undefined) {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }
  if (!Array.isArray(input.content)) {
    throw new RichTextValidationError("validation.richDocumentArray");
  }

  const sanitizedContent = input.content.map((child) => sanitizeNode(child, 1, counters));
  return {
    type: "doc",
    content: sanitizedContent.length > 0 ? sanitizedContent : [{ type: "paragraph" }],
  };
}

/**
 * Extracts normalized plain text directly from a Tiptap JSON document without HTML parsing or
 * entity decoding artifacts.
 */
export function extractRichTextPlainText(doc: RichTextDoc | null | undefined): string {
  if (!doc || doc.type !== "doc" || !Array.isArray(doc.content)) {
    return "";
  }

  const parts: string[] = [];

  const walk = (nodes: readonly RichTextNode[]) => {
    for (const node of nodes) {
      if (node.type === "text" && typeof node.text === "string") {
        parts.push(node.text);
        continue;
      }
      if (node.type === "hardBreak") {
        parts.push(" ");
        continue;
      }
      if (Array.isArray(node.content) && node.content.length > 0) {
        walk(node.content);
      }
      if (BLOCK_SEPARATOR_NODES.has(node.type)) {
        parts.push(" ");
      }
    }
  };

  walk(doc.content);
  return parts.join("").replace(/\s+/g, " ").trim();
}

export function hasMeaningfulRichTextContent(doc: RichTextDoc | null | undefined): boolean {
  return extractRichTextPlainText(doc).length > 0;
}
import type { MessageParams, ValidationKey } from "./validation";
