import { findNeighbour } from "fumadocs-core/page-tree";
import { llms, loader } from "fumadocs-core/source";
import { lucideIconsPlugin } from "fumadocs-core/source/lucide-icons";
import { slugsFromData, slugsPlugin } from "fumadocs-core/source/slugs";
import { statusBadgesPlugin } from "fumadocs-core/source/status-badges";
import { createElement } from "react";

import { canonicalUrl, i18n, type Locale, localeFromPath, prefix } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import { stripBasePath, withBasePath } from "@/lib/base-path";
import { resolveMarkdownLinks } from "@/lib/markdown-links";

import { docGroups } from "./doc-groups";
import { docs } from "./docs";
import { absoluteUrl, appName, docsRoute, repositoryUrl } from "./shared";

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
  const group = docGroups(tree).find(({ pages }) => pages.some((page) => page.url === url));
  const firstPage = group?.pages[0];
  if (typeof group?.name !== "string" || !firstPage) {
    throw new Error(`Missing documentation group for ${url}`);
  }
  const { previous, next } = findNeighbour(tree, url);

  return {
    group: group.name,
    groupUrl: firstPage.url,
    previous: getDocLink(previous?.url),
    next: getDocLink(next?.url),
  };
}

export type DocNavigation = ReturnType<typeof getDocNavigation>;

export const docsLlms = llms(source, {
  renderUrl: (node) => absoluteUrl(withBasePath(`${node.url}.md`)),
  renderPage: async (page) => `# ${page.data.title} (${absoluteUrl(withBasePath(page.url))})

${resolveMarkdownLinks(await page.data.getText("processed"), page.url)}`,
});

function renderLlmsIndex(locale: Locale) {
  // 默认入口同时服务国际读者，保留中文目录并以英文介绍项目。
  const summary = messages[locale === i18n.defaultLanguage ? "en-US" : locale].description;
  return [
    `# ${appName}\n\n> ${summary}\n`,
    `## ${messages[locale].docs}\n`,
    `- [GitHub](${repositoryUrl})`,
    ...i18n.languages.flatMap((target) =>
      ["llms.txt", "llms-full.txt"].map(
        (file) => `- [${target} ${file}](${canonicalUrl(target, "/" + file)})`,
      ),
    ),
    ...docGroups(source.getPageTree(locale)).flatMap(({ name, pages }) => {
      if (typeof name !== "string")
        throw new TypeError("llms.txt requires a plain-text section title");
      return [`\n## ${name}\n`, ...pages.map((page) => docsLlms.indexNode(page, locale))];
    }),
  ].join("\n");
}

export async function serveLlmsDocument(request: Request): Promise<Response> {
  const path = stripBasePath(new URL(request.url).pathname);
  const locale = localeFromPath(path);
  // Fumadocs 的索引按语言取树，单篇 Markdown 则按完整页面 URL 查找。
  const file = path.endsWith(".txt") ? path.slice(prefix(locale).length) : path;
  if (file === "/llms.txt") {
    return new Response(renderLlmsIndex(locale), {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  return (await docsLlms.serve(file, locale)) ?? new Response(null, { status: 404 });
}
