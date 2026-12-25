import path from "node:path";

import { replaceSource } from "fumadocs-core/mdx-plugins/stringifier";
import { defineConfig } from "fumadocs-mdx/config";

import { createLastModifiedResolver } from "./src/lib/last-modified";

const resolveLastModified = createLastModifiedResolver(
  path.resolve(import.meta.dirname, "content/docs"),
);

type MarkdownNode = Parameters<typeof replaceSource>[1];

function remarkCardHeadings() {
  return (tree: MarkdownNode, file: Parameters<typeof replaceSource>[0]) => {
    function visit(node: MarkdownNode) {
      if (node.type === "mdxJsxFlowElement" && node.name === "Card") {
        const title = node.attributes.find(
          (attribute) => attribute.type === "mdxJsxAttribute" && attribute.name === "title",
        )?.value;

        // 保留导航分组标题，让 Markdown 原文与网页共享同一份链接内容。
        if (typeof title === "string") {
          replaceSource(
            file,
            node,
            (source) => `### ${title}\n\n${source.inner(node)}\n`,
            "markdown",
          );
        }
      }
      if ("children" in node) node.children.forEach(visit);
    }

    visit(tree);
  };
}

export default defineConfig({
  plugins: [
    {
      name: "docs-last-modified",
      doc: {
        frontmatter(data) {
          data.lastModified = resolveLastModified(this.filePath, data.lastModified);
        },
      },
    },
  ],
  mdxOptions: {
    // Shiki 默认不保留语言类名，代码块顶栏需要读取围栏的真实语言。
    rehypeCodeOptions: { addLanguageClass: true },
    remarkPlugins: [remarkCardHeadings],
  },
});
