import { findNeighbour, findPath } from "fumadocs-core/page-tree";
import { llms, loader } from "fumadocs-core/source";
import { lucideIconsPlugin } from "fumadocs-core/source/lucide-icons";
import { slugsFromData, slugsPlugin } from "fumadocs-core/source/slugs";
import { statusBadgesPlugin } from "fumadocs-core/source/status-badges";
import { createElement } from "react";

import { i18n, type Locale, localeFromPath, prefix } from "@/i18n/config";
import { siteBasePath, stripBasePath, withBasePath } from "@/lib/base-path";

import { docs } from "./docs";
import { docsRoute } from "./shared";

export const source = loader({
  source: docs.toFumadocsSource(),
  i18n,
  baseUrl: docsRoute,
  plugins: [
    slugsPlugin(slugsFromData()),
    lucideIconsPlugin(),
    statusBadgesPlugin({
      renderBadge(status) {
        return createElement("span", {
          className: "doc-status-sidebar",
          "data-status": status,
          "aria-hidden": true,
        });
      },
    }),
  ],
});

function getDocLink(url: string | undefined) {
  const page = url && source.getPageByUrl(url);
  if (!page) return undefined;

  // 页面树的 name 含侧边栏徽章，翻页使用 frontmatter 中的标题。
  return { url: page.url, title: page.data.title, description: page.data.description };
}

export function getDocNavigation(url: string, locale: Locale) {
  const tree = source.getPageTree(locale);
  const path = findPath(tree.children, (node) => node.type === "page" && node.url === url);
  const group = path?.findLast((node) => node.type === "separator")?.name;
  const { previous, next } = findNeighbour(tree, url);

  return {
    group: typeof group === "string" ? group : undefined,
    previous: getDocLink(previous?.url),
    next: getDocLink(next?.url),
  };
}

export type DocNavigation = ReturnType<typeof getDocNavigation>;

function prefixMarkdownLinks(markdown: string): string {
  if (!siteBasePath) return markdown;
  const lines = markdown.split("\n");
  let fence: string | null = null;
  return lines
    .map((line) => {
      const trimmed = line.trimStart();
      const fenceMatch = /^(`{3,}|~{3,})/u.exec(trimmed);
      if (fenceMatch) {
        const marker = fenceMatch[1]!;
        if (!fence) {
          fence = marker[0]!;
        } else if (marker[0] === fence) {
          fence = null;
        }
        return line;
      }
      if (fence) return line;
      return line.replaceAll(/\]\((\/(?!\/)[^)\s]+)\)/gu, (_match, href: string) => {
        return `](${withBasePath(href)})`;
      });
    })
    .join("\n");
}

export const docsLlms = llms(source, {
  renderUrl: (node) => withBasePath(node.url),
  renderPage: async (page) => `# ${page.data.title} (${withBasePath(page.url)})

${prefixMarkdownLinks(await page.data.getText("processed"))}`,
});

export async function serveLlmsDocument(request: Request): Promise<Response> {
  const path = stripBasePath(new URL(request.url).pathname);
  const locale = localeFromPath(path);
  // Fumadocs 的索引按语言取树，单篇 Markdown 则按完整页面 URL 查找。
  const file = path.endsWith(".txt") ? path.slice(prefix(locale).length) : path;
  return (await docsLlms.serve(file, locale)) ?? new Response(null, { status: 404 });
}
