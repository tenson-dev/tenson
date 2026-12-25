import { remark } from "remark";
import { describe, expect, it } from "vitest";

import { i18n, localeFromPath, prefix, stripBasePath, withBasePath } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import { ui } from "@/i18n/ui";
import { extractMarkdownLinks, resolveMarkdownLinks } from "@/lib/markdown-links";
import {
  appName,
  docsRoute,
  adminUrl,
  apiReferenceUrl,
  repositoryUrl,
  siteUrl,
} from "@/lib/shared";

import { docUrls, useDocsSource } from "../support/docs";

describe("apps/web localized docs, Markdown, search and navigation", () => {
  const getSource = useDocsSource();

  it("provides Chinese branding, project links, and type-checked Fumadocs i18n keys", () => {
    expect(appName).toBe("Tenson");
    const zhCnTranslations = ui["zh-CN"];
    expect(messages["zh-CN"].title).toContain("RBAC");
    expect(docsRoute).toBe("/docs");
    expect(messages["zh-CN"].title).toContain("AI 智能体");
    expect(repositoryUrl).toBe("https://github.com/tenson-dev/tenson");
    expect(adminUrl).toBe(process.env.VITE_ADMIN_URL?.trim() || undefined);
    expect(apiReferenceUrl).toBe(process.env.VITE_API_REFERENCE_URL?.trim() || undefined);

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

        // 公开官方文档不暴露内部 ADR / Spec 编号或决策锚点。
        expect(markdown, `${page.url} leaked internal ADR or Spec reference`).not.toMatch(
          /\bADR-\d{4}\b|#adr-|\bSpec\s+\d+\b/i,
        );
      }
    },
  );

  it.each(i18n.languages)("publishes a compact overview FAQ in %s Markdown", async (locale) => {
    const url = withBasePath(prefix(locale) + "/docs.md");
    const response = await getSource().serveLlmsDocument(new Request(siteUrl + url));
    const markdown = await response.text();
    const questions = markdown.match(/^#{2,6} .+[?？]\n+[^#\s]/gmu) ?? [];
    expect([5, 6]).toContain(questions.length);
  });

  it.each(i18n.languages)("publishes sitemap date instructions in %s Markdown", async (locale) => {
    const url = withBasePath(prefix(locale) + "/docs/deployment.md");
    const response = await getSource().serveLlmsDocument(new Request(siteUrl + url));
    const markdown = await response.text();
    expect(markdown).toContain("git fetch --unshallow");
    expect(markdown).toContain("/sitemap.xml");
    expect(markdown).toContain("<lastmod>");
    expect(markdown).toContain("lastModified");
  });

  it.each(i18n.languages)("generates llms indexes and per-page Markdown for %s", async (locale) => {
    const loadedSource = getSource();
    const pages = loadedSource.source.getPages(locale);
    const base = "http://localhost:3002" + withBasePath(prefix(locale) + "/");

    const llmsFiles = await loadedSource.docsLlms.files(locale);
    expect(llmsFiles).toContain("/llms.txt");
    expect(llmsFiles).toContain("/llms-full.txt");

    const llmsTxtRes = await loadedSource.serveLlmsDocument(new Request(base + "llms.txt"));
    expect(llmsTxtRes.status).toBe(200);
    const llmsTxt = await llmsTxtRes.text();
    expect(llmsTxt).toMatch(/^# Tenson\n\n> .+/u);
    expect(llmsTxt).toContain(messages[locale === "zh-CN" ? "en-US" : locale].description);
    expect(llmsTxt).toContain(`](${repositoryUrl})`);
    for (const target of i18n.languages) {
      for (const file of ["llms.txt", "llms-full.txt"]) {
        expect(llmsTxt).toContain(`](${siteUrl}${withBasePath(prefix(target) + "/" + file)})`);
      }
    }
    expect(llmsTxt.match(/^## .+/gmu)).toHaveLength(6);
    const links = Array.from(llmsTxt.matchAll(/\]\(([^)]+\.md)\)/g), (match) => match[1]);
    expect(links).toEqual(docUrls(locale).map((url) => siteUrl + withBasePath(url + ".md")));

    const llmsFullRes = await loadedSource.serveLlmsDocument(new Request(base + "llms-full.txt"));
    expect(llmsFullRes.status).toBe(200);
    const llmsFullTxt = await llmsFullRes.text();
    const headingId = /^#{1,6} .+ \[#.+\]$/mu;
    expect(headingId.test(llmsFullTxt)).toBe(false);

    for (const page of pages) {
      const mdPath = `${page.url}.md`;
      expect(llmsFiles).toContain(mdPath);
      expect(llmsTxt).toContain(mdPath);
      expect(llmsFullTxt).toContain(page.data.title);

      const mdRes = await loadedSource.serveLlmsDocument(
        new Request(`http://localhost:3002${withBasePath(mdPath)}`),
      );
      expect(mdRes.status, `expected 200 for ${mdPath}`).toBe(200);
      const markdown = await mdRes.text();
      const heading = `# ${page.data.title} (${siteUrl}${withBasePath(page.url)})`;
      expect(markdown.split("\n")[0]).toBe(heading);
      expect(llmsFullTxt).toContain(heading);
      expect(
        extractMarkdownLinks(markdown).every((url) => URL.canParse(url)),
        mdPath,
      ).toBe(true);
      expect(headingId.test(markdown), mdPath).toBe(false);
    }

    const notFoundRes = await loadedSource.serveLlmsDocument(
      new Request(base + "docs/does-not-exist.md"),
    );
    expect(notFoundRes.status).toBe(404);
  });

  it("resolves page-relative and fragment links without rewriting examples or external URLs", () => {
    const example = [
      "`[link](./ignored)`",
      "",
      "~~~md",
      "## Heading [#example]",
      "[link](#example)",
      "~~~",
      "[GitHub](https://github.com/tenson-dev/tenson)",
    ].join("\n");
    const markdown = [
      "[Audit](./audit-and-crypto) [Section](#section)",
      '[ref]: <../docs> "Docs"',
      example,
    ].join("\n\n");
    const page = "/en-US/docs/deployment";
    const base = siteUrl + withBasePath("/en-US/docs");
    expect(resolveMarkdownLinks(markdown, page)).toBe(
      [
        `[Audit](${base}/audit-and-crypto) [Section](${base}/deployment#section)`,
        `[ref]: <${base}> "Docs"`,
        example,
      ].join("\n\n"),
    );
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

    const rewritten = resolveMarkdownLinks(sample, "/docs", "https://example.com/docs");
    expect(rewritten).toContain(
      '[Quick start](https://example.com/docs/docs/getting-started "Quick start")',
    );
    expect(rewritten).toContain("`[code](/docs/ignored)`");
    expect(rewritten).toContain("[Fenced](/docs/fenced)");
    expect(rewritten).toContain(
      '[部署](https://example.com/docs/docs/deployment?from=readme&amp;lang=en "/docs/deployment?from=readme&lang=en")',
    );
    expect(rewritten).toContain(
      '[Angle](<https://example.com/docs/docs/deployment?from=readme&amp;lang=en> "/docs/deployment?from=readme&lang=en")',
    );
    expect(rewritten).toContain(
      '[ref]: https://example.com/docs/docs/deployment?from=ref&amp;lang=ja "Deploy"',
    );
    expect(extractMarkdownLinks(rewritten)).toEqual([
      "https://example.com/docs/docs/getting-started",
      "https://example.com/docs/docs/deployment?from=readme&lang=en",
      "https://example.com/docs/docs/deployment?from=readme&lang=en",
      "https://example.com/docs/docs/deployment?from=ref&lang=ja",
    ]);

    const tensonRewritten = resolveMarkdownLinks(
      '[部署](/docs/deployment?from=readme&amp;lang=en "/docs/deployment?from=readme&lang=en")',
      "/docs",
      "https://example.com/tenson",
    );
    expect(tensonRewritten).toBe(
      '[部署](https://example.com/tenson/docs/deployment?from=readme&amp;lang=en "/docs/deployment?from=readme&lang=en")',
    );
    expect(extractMarkdownLinks(tensonRewritten)).toEqual([
      "https://example.com/tenson/docs/deployment?from=readme&lang=en",
    ]);

    // Image alt containing nested bracketed link, image wrapped in link (including title with `](`),
    // inline code spans with longer inner backtick runs, and entity-encoded destinations (`&#47;`,
    // `&#41;`, `&#32;`) must all re-parse with exact URLs, code spans, alt text, and titles.
    const tricky = [
      '![view [docs](/docs)](/favicon.svg "logo")',
      "",
      '[![view docs](/favicon.svg "logo")](/docs/deployment "/docs/deployment")',
      "",
      '[围栏示例 `a ``` ](/docs/getting-started)` 和说明](/docs "Code example review")',
      "",
      '[![标记](/favicon.svg "literal ](")](/docs "Image link review")',
      "",
      '[部署](&#47;docs/deployment?q=a&#41;b "search")',
      "",
      '[空格](&#47;docs/deployment?q=hello&#32;world "space")',
      "",
      "[首页](&#47;)",
      "",
      '[code `[x](/bad)` text](/docs/getting-started "title")',
    ].join("\n");

    const rewrittenTricky = resolveMarkdownLinks(tricky, "/docs", "https://example.com/tenson");
    expect(rewrittenTricky).toContain(
      '![view [docs](/docs)](https://example.com/tenson/favicon.svg "logo")',
    );
    expect(rewrittenTricky).toContain(
      '[![view docs](https://example.com/tenson/favicon.svg "logo")](https://example.com/tenson/docs/deployment "/docs/deployment")',
    );
    expect(rewrittenTricky).toContain(
      '[围栏示例 `a ``` ](/docs/getting-started)` 和说明](https://example.com/tenson/docs "Code example review")',
    );
    expect(rewrittenTricky).toContain(
      '[![标记](https://example.com/tenson/favicon.svg "literal ](")](https://example.com/tenson/docs "Image link review")',
    );
    expect(rewrittenTricky).toContain("`[x](/bad)`");

    interface ParsedNode {
      type: string;
      url?: string;
      title?: string | null;
      alt?: string | null;
      value?: string;
      children?: ParsedNode[];
    }
    const parsedTree = remark().parse(rewrittenTricky) as unknown as ParsedNode;
    const collected: Array<{
      type: string;
      url?: string;
      title?: string | null;
      alt?: string | null;
      inlineCodes?: string[];
    }> = [];
    const collect = (node: ParsedNode) => {
      if (node.type === "link" || node.type === "image") {
        const inlineCodes =
          node.type === "link"
            ? (node.children ?? [])
                .filter((child) => child.type === "inlineCode")
                .map((child) => child.value ?? "")
            : undefined;
        collected.push({
          type: node.type,
          url: node.url,
          title: node.title ?? null,
          ...(node.type === "image" ? { alt: node.alt ?? null } : {}),
          ...(inlineCodes && inlineCodes.length > 0 ? { inlineCodes } : {}),
        });
      }
      for (const child of node.children ?? []) {
        collect(child);
      }
    };
    collect(parsedTree);
    expect(collected).toEqual([
      {
        type: "image",
        url: "https://example.com/tenson/favicon.svg",
        title: "logo",
        alt: "view docs",
      },
      {
        type: "link",
        url: "https://example.com/tenson/docs/deployment",
        title: "/docs/deployment",
      },
      {
        type: "image",
        url: "https://example.com/tenson/favicon.svg",
        title: "logo",
        alt: "view docs",
      },
      {
        type: "link",
        url: "https://example.com/tenson/docs",
        title: "Code example review",
        inlineCodes: ["a ``` ](/docs/getting-started)"],
      },
      {
        type: "link",
        url: "https://example.com/tenson/docs",
        title: "Image link review",
      },
      {
        type: "image",
        url: "https://example.com/tenson/favicon.svg",
        title: "literal ](",
        alt: "标记",
      },
      {
        type: "link",
        url: "https://example.com/tenson/docs/deployment?q=a)b",
        title: "search",
      },
      {
        type: "link",
        url: "https://example.com/tenson/docs/deployment?q=hello world",
        title: "space",
      },
      {
        type: "link",
        url: "https://example.com/tenson/",
        title: null,
      },
      {
        type: "link",
        url: "https://example.com/tenson/docs/getting-started",
        title: "title",
        inlineCodes: ["[x](/bad)"],
      },
    ]);
  });

  it("keeps siteBasePath stripping separate from locale detection when basePath matches a locale", () => {
    for (const localeBase of ["/en-US", "/ja-JP"] as const) {
      const expectedLocale = localeBase.slice(1);
      // Default zh-CN pages live directly under `${localeBase}/...` -> stripped once to `/...` -> zh-CN.
      expect(localeFromPath(stripBasePath(`${localeBase}/`, localeBase))).toBe("zh-CN");
      expect(localeFromPath(stripBasePath(`${localeBase}/docs.md`, localeBase))).toBe("zh-CN");
      expect(localeFromPath(stripBasePath(`${localeBase}/llms.txt`, localeBase))).toBe("zh-CN");

      // Same-named locale pages live under `${localeBase}${localeBase}/...` -> stripped once to `${localeBase}/...` -> expectedLocale.
      expect(localeFromPath(stripBasePath(`${localeBase}${localeBase}`, localeBase))).toBe(
        expectedLocale,
      );
      expect(localeFromPath(stripBasePath(`${localeBase}${localeBase}/docs.md`, localeBase))).toBe(
        expectedLocale,
      );
      expect(localeFromPath(stripBasePath(`${localeBase}${localeBase}/llms.txt`, localeBase))).toBe(
        expectedLocale,
      );
    }
  });
});
