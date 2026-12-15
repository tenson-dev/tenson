import { remark } from "remark";

import { siteBasePath } from "@/lib/base-path";

interface MdastNode {
  type: string;
  url?: string;
  title?: string | null;
  alt?: string | null;
  children?: MdastNode[];
}

interface MicromarkToken {
  start?: { offset?: number };
  end?: { offset?: number };
}

interface FromMarkdownContext {
  stack: MdastNode[];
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

/**
 * Rewrites every root-relative CommonMark link, image, and definition destination by recording
 * exact destination token offsets directly from remark/micromark's `fromMarkdownExtensions`.
 *
 * Because spans are keyed by the live mdast node in a `WeakMap` and applied only to nodes that
 * survive in the final AST, inline code spans of arbitrary backtick length, titles containing
 * `](`, nested images, autolinks, inline HTML attributes, and entity-encoded characters (`&#47;`,
 * `&#41;`, `&#32;`, `&amp;`) are all handled with full CommonMark fidelity and zero manual
 * bracket scanning.
 */
export function prefixMarkdownLinks(markdown: string, basePath = siteBasePath): string {
  if (!basePath) return markdown;

  const destinationOffsets = new WeakMap<MdastNode, number>();
  const recordDestination = (isAngleBracketed: boolean) =>
    function (this: FromMarkdownContext, token: MicromarkToken) {
      const node = this.stack.at(-1);
      const tokenStart = token.start?.offset;
      if (!node || typeof tokenStart !== "number") return;
      const insertOffset =
        isAngleBracketed && markdown[tokenStart] === "<" ? tokenStart + 1 : tokenStart;
      destinationOffsets.set(node, insertOffset);
    };

  const processor = remark().data("fromMarkdownExtensions", [
    {
      exit: {
        resourceDestinationRaw: recordDestination(false),
        resourceDestinationLiteral: recordDestination(true),
        definitionDestinationRaw: recordDestination(false),
        definitionDestinationLiteral: recordDestination(true),
      },
    },
  ]);

  const tree = processor.parse(markdown) as unknown as MdastNode;
  const insertOffsets: number[] = [];

  walkMarkdownNodes(tree, (node) => {
    if (!LINK_NODE_TYPES.has(node.type) || !isRootRelativeUrl(node.url)) return;
    const offset = destinationOffsets.get(node);
    if (offset !== undefined) {
      insertOffsets.push(offset);
    }
  });

  if (insertOffsets.length === 0) return markdown;

  insertOffsets.sort((a, b) => b - a);
  let output = markdown;
  for (const offset of insertOffsets) {
    output = output.slice(0, offset) + basePath + output.slice(offset);
  }
  return output;
}
