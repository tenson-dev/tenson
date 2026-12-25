import { remark } from "remark";

import { siteBasePath } from "@/lib/base-path";
import { siteUrl } from "@/lib/shared";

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

export function extractMarkdownLinks(markdown: string): string[] {
  const tree = markdownParser.parse(markdown) as unknown as MdastNode;
  const links: string[] = [];
  walkMarkdownNodes(tree, (node) => {
    if (LINK_NODE_TYPES.has(node.type) && node.url !== undefined) {
      links.push(node.url);
    }
  });
  return links;
}

// 仅修改最终 AST 中真实链接的目标区间，保留示例代码、标题和嵌套图片的原始 Markdown。
export function resolveMarkdownLinks(
  markdown: string,
  pagePath: string,
  root = siteUrl + siteBasePath,
): string {
  const destinations = new WeakMap<MdastNode, { start: number; end: number }>();
  const recordDestination = (isAngleBracketed: boolean) =>
    function (this: FromMarkdownContext, token: MicromarkToken) {
      const node = this.stack.at(-1);
      const start = token.start?.offset;
      const end = token.end?.offset;
      if (!node || start === undefined || end === undefined) return;
      destinations.set(
        node,
        isAngleBracketed && markdown[start] === "<"
          ? { start: start + 1, end: end - 1 }
          : { start, end },
      );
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
  const edits: { start: number; end: number; text: string }[] = [];
  walkMarkdownNodes(tree, (node) => {
    const destination = destinations.get(node);
    if (!destination || !node.url || URL.canParse(node.url)) return;
    const { start, end } = destination;
    // 根相对路径只插入站点前缀，避免重新编码查询串和 Markdown 字符实体。
    if (isRootRelativeUrl(node.url)) {
      edits.push({ start, end: start, text: root });
    } else {
      const text = new URL(node.url, root + pagePath).href
        .replaceAll("(", "%28")
        .replaceAll(")", "%29");
      edits.push({ start, end, text });
    }
  });

  let output = markdown;
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    output = output.slice(0, start) + text + output.slice(end);
  }
  return output;
}
