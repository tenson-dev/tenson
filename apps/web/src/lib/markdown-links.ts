import { remark } from "remark";

import { siteBasePath, withBasePath } from "@/lib/base-path";

interface MdastPosition {
  start?: { offset?: number };
  end?: { offset?: number };
}

interface MdastNode {
  type: string;
  url?: string;
  alt?: string | null;
  children?: MdastNode[];
  position?: MdastPosition;
}

const markdownParser = remark();
const LINK_NODE_TYPES = new Set(["link", "image", "definition"]);

function isRootRelativeUrl(url: string | undefined): url is string {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//");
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

function locateNodeUrlSpan(
  markdown: string,
  node: MdastNode,
  url: string,
): { start: number; end: number } | null {
  const nodeStart = node.position?.start?.offset;
  const nodeEnd = node.position?.end?.offset;
  if (nodeStart === undefined || nodeEnd === undefined) return null;

  let searchFrom = nodeStart;
  if (node.type === "link") {
    const lastChildEnd = node.children?.at(-1)?.position?.end?.offset ?? nodeStart;
    const paren = markdown.indexOf("(", lastChildEnd);
    if (paren === -1 || paren >= nodeEnd) return null;
    searchFrom = paren + 1;
  } else if (node.type === "image") {
    const afterAlt = nodeStart + 2 + (node.alt?.length ?? 0);
    const sep = markdown.indexOf("](", Math.min(afterAlt, nodeEnd));
    if (sep === -1 || sep >= nodeEnd) return null;
    searchFrom = sep + 2;
  } else if (node.type === "definition") {
    const colon = markdown.indexOf("]:", nodeStart);
    if (colon === -1 || colon >= nodeEnd) return null;
    searchFrom = colon + 2;
  }

  const urlStart = markdown.indexOf(url, searchFrom);
  if (urlStart === -1 || urlStart + url.length > nodeEnd) {
    return null;
  }
  return { start: urlStart, end: urlStart + url.length };
}

export function prefixMarkdownLinks(markdown: string, basePath = siteBasePath): string {
  if (!basePath) return markdown;
  const tree = markdownParser.parse(markdown) as unknown as MdastNode;
  const edits: Array<{ start: number; end: number; replacement: string }> = [];

  walkMarkdownNodes(tree, (node) => {
    if (!LINK_NODE_TYPES.has(node.type) || !isRootRelativeUrl(node.url)) return;
    const span = locateNodeUrlSpan(markdown, node, node.url);
    if (!span) return;
    edits.push({
      start: span.start,
      end: span.end,
      replacement: withBasePath(node.url, basePath),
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
