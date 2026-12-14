import { remark } from "remark";

import { siteBasePath, withBasePath } from "@/lib/base-path";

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

function findUnescapedDelimiter(
  markdown: string,
  from: number,
  end: number,
  target: string,
): number {
  for (let i = from; i <= end - target.length; i += 1) {
    if (markdown[i] === "\\") {
      i += 1;
      continue;
    }
    if (markdown.startsWith(target, i)) {
      return i;
    }
  }
  return -1;
}

function locateDestinationStart(markdown: string, node: MdastNode, nodeEnd: number): number {
  const nodeStart = node.position?.start?.offset;
  if (nodeStart === undefined) return -1;

  if (node.type === "link") {
    const afterChildren = node.children?.at(-1)?.position?.end?.offset ?? nodeStart + 1;
    const sep = findUnescapedDelimiter(markdown, afterChildren, nodeEnd, "](");
    return sep === -1 ? -1 : sep + 2;
  }

  if (node.type === "image") {
    const sep = findUnescapedDelimiter(markdown, nodeStart + 2, nodeEnd, "](");
    return sep === -1 ? -1 : sep + 2;
  }

  if (node.type === "definition") {
    const sep = findUnescapedDelimiter(markdown, nodeStart + 1, nodeEnd, "]:");
    return sep === -1 ? -1 : sep + 2;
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

    const rawDest = markdown.slice(span.start, span.end);
    if (rawDest.startsWith("/")) {
      edits.push({
        start: span.start,
        end: rawDest === "/" ? span.end : span.start,
        replacement: rawDest === "/" ? withBasePath("/", basePath) : basePath,
      });
    } else {
      // Destination begins with an entity/escape representing `/` (e.g. `&#47;docs`).
      edits.push({
        start: span.start,
        end: span.end,
        replacement: withBasePath(node.url, basePath),
      });
    }
  });

  if (edits.length === 0) return markdown;

  edits.sort((a, b) => b.start - a.start);
  let output = markdown;
  for (const edit of edits) {
    output = output.slice(0, edit.start) + edit.replacement + output.slice(edit.end);
  }
  return output;
}
