import { remark } from "remark";

import { siteBasePath } from "@/lib/base-path";

interface MdastPosition {
  start?: { offset?: number };
  end?: { offset?: number };
}

interface MdastNode {
  type: string;
  url?: string;
  title?: string | null;
  alt?: string | null;
  children?: MdastNode[];
  position?: MdastPosition;
}

const markdownParser = remark();
const LINK_NODE_TYPES = new Set(["link", "image", "definition"]);

function isRootRelativeUrl(url: string | undefined): url is string {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//");
}

function isAsciiWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function walkMarkdownNodes(node: MdastNode, visit: (current: MdastNode) => void): void {
  visit(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      walkMarkdownNodes(child, visit);
    }
  }
}

export function extractRootRelativeMarkdownLinks(markdown: string): string[] {
  const tree = markdownParser.parse(markdown) as unknown as MdastNode;
  const links: string[] = [];
  walkMarkdownNodes(tree, (node) => {
    if (LINK_NODE_TYPES.has(node.type) && isRootRelativeUrl(node.url)) {
      links.push(node.url);
    }
  });
  return links;
}

function findClosingBracketForLabel(markdown: string, openBracket: number, end: number): number {
  if (markdown[openBracket] !== "[") return -1;
  let depth = 1;
  for (let i = openBracket + 1; i < end; i += 1) {
    const ch = markdown[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "`") {
      let tickCount = 1;
      while (i + tickCount < end && markdown[i + tickCount] === "`") {
        tickCount += 1;
      }
      const closing = markdown.indexOf("`".repeat(tickCount), i + tickCount);
      if (closing !== -1 && closing < end) {
        i = closing + tickCount - 1;
        continue;
      }
      i += tickCount - 1;
      continue;
    }
    if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function locateDestinationStart(markdown: string, node: MdastNode, nodeEnd: number): number {
  const nodeStart = node.position?.start?.offset;
  if (nodeStart === undefined) return -1;

  if (node.type === "link") {
    const closeBracket = findClosingBracketForLabel(markdown, nodeStart, nodeEnd);
    return closeBracket !== -1 && markdown[closeBracket + 1] === "(" ? closeBracket + 2 : -1;
  }

  if (node.type === "image") {
    const closeBracket =
      markdown[nodeStart] === "!"
        ? findClosingBracketForLabel(markdown, nodeStart + 1, nodeEnd)
        : -1;
    return closeBracket !== -1 && markdown[closeBracket + 1] === "(" ? closeBracket + 2 : -1;
  }

  if (node.type === "definition") {
    const closeBracket = findClosingBracketForLabel(markdown, nodeStart, nodeEnd);
    return closeBracket !== -1 && markdown[closeBracket + 1] === ":" ? closeBracket + 2 : -1;
  }

  return -1;
}

/**
 * Parses the exact CommonMark link/image/definition destination span directly after `(` or `]:`
 * so HTML character references (such as `&amp;`) and identical strings inside link titles never
 * confuse destination rewriting.
 */
function locateDestinationSpan(
  markdown: string,
  node: MdastNode,
): { start: number; end: number; angleBracketed: boolean } | null {
  const nodeEnd = node.position?.end?.offset;
  if (nodeEnd === undefined) return null;

  let cursor = locateDestinationStart(markdown, node, nodeEnd);
  if (cursor === -1) return null;

  while (cursor < nodeEnd && isAsciiWhitespace(markdown[cursor])) {
    cursor += 1;
  }
  if (cursor >= nodeEnd) return null;

  if (markdown[cursor] === "<") {
    const start = cursor + 1;
    for (let i = start; i < nodeEnd; i += 1) {
      if (markdown[i] === "\\") {
        i += 1;
        continue;
      }
      if (markdown[i] === ">") {
        return { start, end: i, angleBracketed: true };
      }
      if (markdown[i] === "\n" || markdown[i] === "\r") {
        return null;
      }
    }
    return null;
  }

  const start = cursor;
  let parenDepth = 0;
  let i = start;
  for (; i < nodeEnd; i += 1) {
    const ch = markdown[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (isAsciiWhitespace(ch)) {
      break;
    }
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      if (parenDepth === 0) {
        break;
      }
      parenDepth -= 1;
    }
  }
  if (i <= start) return null;
  return { start, end: i, angleBracketed: false };
}

export function prefixMarkdownLinks(markdown: string, basePath = siteBasePath): string {
  if (!basePath) return markdown;
  const tree = markdownParser.parse(markdown) as unknown as MdastNode;
  const edits: Array<{ start: number; end: number; replacement: string }> = [];

  walkMarkdownNodes(tree, (node) => {
    if (!LINK_NODE_TYPES.has(node.type) || !isRootRelativeUrl(node.url)) return;
    const span = locateDestinationSpan(markdown, node);
    if (!span) return;

    // Insert basePath directly before the raw destination span so entity-encoded characters
    // (such as `&#47;`, `&#41;`, `&#32;`, `&amp;`), backslash escapes, titles, and alt text remain intact.
    edits.push({
      start: span.start,
      end: span.start,
      replacement: basePath,
    });
  });

  if (edits.length === 0) return markdown;

  edits.sort((a, b) => b.start - a.start);
  let output = markdown;
  for (const edit of edits) {
    output = output.slice(0, edit.start) + edit.replacement + output.slice(edit.end);
  }
  return output;
}
