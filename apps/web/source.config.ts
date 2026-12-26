import path from "node:path";

import { replaceSource } from "fumadocs-core/mdx-plugins/stringifier";
import { defineConfig } from "fumadocs-mdx/config";

import { createLastModifiedResolver } from "./src/lib/last-modified";

const resolveLastModified = createLastModifiedResolver(
  path.resolve(import.meta.dirname, "content/docs"),
);

type MarkdownNode = Parameters<typeof replaceSource>[1];

function remarkDocComponents() {
  return (tree: MarkdownNode, file: Parameters<typeof replaceSource>[0]) => {
    function visit(node: MarkdownNode) {
      if (node.type === "mdxJsxFlowElement") {
        const text = (name: string) => {
          const value = node.attributes.find(
            (attribute) => attribute.type === "mdxJsxAttribute" && attribute.name === name,
          )?.value;
          return typeof value === "string" ? value : undefined;
        };

        // Markdown 副本也需要保留只写在组件属性中的标题、目录名和截图地址。
        if (node.name === "Card" || node.name === "Tab" || node.name === "Accordion") {
          const title = text(node.name === "Tab" ? "value" : "title");
          if (title) {
            replaceSource(file, node, (s) => `### ${title}\n\n${s.inner(node)}\n`, "markdown");
          }
        } else if (node.name === "ImageZoom" && text("src")) {
          replaceSource(file, node, `![${text("alt") ?? ""}](${text("src")})`, "markdown");
        } else if (node.name === "File" || node.name === "Folder") {
          const name = text("name");
          if (name) {
            replaceSource(
              file,
              node,
              (s) => {
                const children = s.inner(node).trim();
                return `- ${name}${children ? "\n  " + children.replaceAll("\n", "\n  ") : ""}`;
              },
              "markdown",
            );
          }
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
    remarkPlugins: [remarkDocComponents],
  },
});
