import { describe, expect, it } from "vitest";

import { i18n, prefix, withBasePath } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import { ui } from "@/i18n/ui";
import { extractRootRelativeMarkdownLinks, prefixMarkdownLinks } from "@/lib/markdown-links";
import { appName, docsRoute, localAdminUrl, localApiReferenceUrl } from "@/lib/shared";

import { docUrls, useDocsSource } from "../support/docs";

describe("apps/web localized docs, Markdown, search and navigation", () => {
  const getSource = useDocsSource();

  it("provides Chinese branding, local links, and type-checked Fumadocs i18n keys", () => {
    expect(appName).toBe("TanStack Admin");
    const zhCnTranslations = ui["zh-CN"];
    expect(messages["zh-CN"].title).toContain("RBAC");
    expect(docsRoute).toBe("/docs");
    expect(localAdminUrl).toBe("http://localhost:3000");
    expect(localApiReferenceUrl).toBe("http://localhost:3001/reference");

    expect(zhCnTranslations["Search(search trigger)"]).toBe("搜索文档");
    expect(zhCnTranslations["On this page(table of contents)"]).toBe("本页目录");
    expect(zhCnTranslations["Copy Markdown(page actions)"]).toBe("复制 Markdown");
    expect(zhCnTranslations["Skip to Content(skip link)"]).toBe("跳至正文");
    expect(zhCnTranslations["Previous Page(pagination)"]).toBe("上一页");
    expect(zhCnTranslations["Next Page(pagination)"]).toBe("下一页");
    expect(zhCnTranslations["No results found(search dialog)"]).toBe("未找到匹配文档");
    expect(zhCnTranslations["Page Not Found(404 not found page)"]).toBe("页面不存在");
  });

  // CI 冷启动的首轮验证需要编译当前语种的全部 MDX 页面。
  it.each(i18n.languages)(
    "validates compiled MDX and links in %s",
    { timeout: 30_000 },
    async (locale) => {
      const pages = getSource().source.getPages(locale);
      const expectedUrls = docUrls(locale);
      expect(pages.map((page) => page.url).sort()).toEqual(expectedUrls.toSorted());
      const validUrlSet = new Set(expectedUrls);

      for (const page of pages) {
        expect(page.data.title, `${page.url} missing title`).toBeTruthy();
        expect(page.data.description, `${page.url} missing description`).toBeTruthy();

        const markdown = await page.data.getText("processed");
        expect(markdown.trim().length, `${page.url} has empty markdown`).toBeGreaterThan(100);

        for (const match of markdown.matchAll(/\]\((\/[^#)]+)(?:#[^)]*)?\)/g)) {
          const href = match[1];
          expect(
            href && validUrlSet.has(href),
            `broken internal link "${href}" in ${page.url}`,
          ).toBe(true);
        }

        // 术语表会列出禁用的同义词，正文中对 User 的称呼仍应统一。
        const linesOutsideAvoidRow = markdown
          .split(/\r?\n/)
          .filter((line) => !line.includes("Account / 账号"))
          .join("\n");
        expect(linesOutsideAvoidRow, `${page.url} used forbidden term "账号"`).not.toContain(
          "账号",
        );
      }
    },
  );

  it.each(i18n.languages)("generates llms indexes and per-page Markdown for %s", async (locale) => {
    const loadedSource = getSource();
    const pages = loadedSource.source.getPages(locale);
    const base = "http://localhost:3002" + prefix(locale);

    const llmsFiles = await loadedSource.docsLlms.files(locale);
    expect(llmsFiles).toContain("/llms.txt");
    expect(llmsFiles).toContain("/llms-full.txt");

    const llmsTxtRes = await loadedSource.serveLlmsDocument(new Request(base + "/llms.txt"));
    expect(llmsTxtRes.status).toBe(200);
    const llmsTxt = await llmsTxtRes.text();
    const links = Array.from(llmsTxt.matchAll(/\]\((\/[^)]+\.md)\)/g), (match) => match[1]);
    expect(links).toEqual(docUrls(locale).map((url) => url + ".md"));

    const llmsFullRes = await loadedSource.serveLlmsDocument(new Request(base + "/llms-full.txt"));
    expect(llmsFullRes.status).toBe(200);
    const llmsFullTxt = await llmsFullRes.text();

    for (const page of pages) {
      const mdPath = `${page.url}.md`;
      expect(llmsFiles).toContain(mdPath);
      expect(llmsTxt).toContain(mdPath);
      expect(llmsFullTxt).toContain(page.data.title);

      const mdRes = await loadedSource.serveLlmsDocument(
        new Request(`http://localhost:3002${mdPath}`),
      );
      expect(mdRes.status, `expected 200 for ${mdPath}`).toBe(200);
      expect(await mdRes.text()).toContain(page.data.title);
    }

    const notFoundRes = await loadedSource.serveLlmsDocument(
      new Request(base + "/docs/does-not-exist.md"),
    );
    expect(notFoundRes.status).toBe(404);
  });

  it("prefixes Markdown AST links safely for colliding base paths, titled links, and inline/fenced code", () => {
    expect(withBasePath("/docs/getting-started.md", "/docs")).toBe("/docs/docs/getting-started.md");
    expect(withBasePath("/", "/docs")).toBe("/docs/");

    const sample = [
      'See [Quick start](/docs/getting-started "Quick start") and inline `[code](/docs/ignored)`.',
      "",
      "```md",
      "[Fenced](/docs/fenced)",
      "```",
      "",
      '[部署](/docs/deployment?from=readme&amp;lang=en "/docs/deployment?from=readme&lang=en")',
      '[Angle](</docs/deployment?from=readme&amp;lang=en> "/docs/deployment?from=readme&lang=en")',
      "",
      '[ref]: /docs/deployment?from=ref&amp;lang=ja "Deploy"',
    ].join("\n");

    const rewritten = prefixMarkdownLinks(sample, "/docs");
    expect(rewritten).toContain('[Quick start](/docs/docs/getting-started "Quick start")');
    expect(rewritten).toContain("`[code](/docs/ignored)`");
    expect(rewritten).toContain("[Fenced](/docs/fenced)");
    expect(rewritten).toContain(
      '[部署](/docs/docs/deployment?from=readme&amp;lang=en "/docs/deployment?from=readme&lang=en")',
    );
    expect(rewritten).toContain(
      '[Angle](</docs/docs/deployment?from=readme&amp;lang=en> "/docs/deployment?from=readme&lang=en")',
    );
    expect(rewritten).toContain('[ref]: /docs/docs/deployment?from=ref&amp;lang=ja "Deploy"');
    expect(extractRootRelativeMarkdownLinks(rewritten)).toEqual([
      "/docs/docs/getting-started",
      "/docs/docs/deployment?from=readme&lang=en",
      "/docs/docs/deployment?from=readme&lang=en",
      "/docs/docs/deployment?from=ref&lang=ja",
    ]);

    const tanstackRewritten = prefixMarkdownLinks(
      '[部署](/docs/deployment?from=readme&amp;lang=en "/docs/deployment?from=readme&lang=en")',
      "/tanstack-admin",
    );
    expect(tanstackRewritten).toBe(
      '[部署](/tanstack-admin/docs/deployment?from=readme&amp;lang=en "/docs/deployment?from=readme&lang=en")',
    );
    expect(extractRootRelativeMarkdownLinks(tanstackRewritten)).toEqual([
      "/tanstack-admin/docs/deployment?from=readme&lang=en",
    ]);
  });
});
