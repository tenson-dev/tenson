import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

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

import { docUrls, expectedGroups, useDocsSource, WEB_ROOT } from "../support/docs";
import { expectLlmsIndex, expectPageMarkdown } from "../support/llms";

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

  it("ships a distinct MDX file for every locale and topic", () => {
    // 缺少译文时，语言回退仍可能让页面 URL 可访问。
    const files = readdirSync(path.join(WEB_ROOT, "content/docs"), {
      recursive: true,
      encoding: "utf8",
    }).filter((file) => file.endsWith(".mdx"));
    const originals = files.filter(
      (file) => !file.endsWith(".en-US.mdx") && !file.endsWith(".ja-JP.mdx"),
    );
    expect(originals).toHaveLength(29);
    const expected = originals.flatMap((file) =>
      i18n.languages.map((locale) =>
        locale === "zh-CN" ? file : file.replace(/\.mdx$/u, `.${locale}.mdx`),
      ),
    );
    expect(new Set(files)).toEqual(new Set(expected));
  });

  it("redirects each retired URL directly to its localized canonical page", () => {
    const moves = {
      "auth-and-sessions": "platform/auth-and-sessions",
      "org-rbac-datascope": "platform/rbac-and-data-scope",
      "dicts-and-configs": "platform/dicts-and-settings",
      "files-and-attachments": "platform/files-and-attachments",
      "excel-import-export": "platform/excel-import-export",
      "async-jobs-and-scheduler": "platform/jobs-and-webhooks",
      "notices-and-richtext": "platform/notices-and-realtime",
      "api-security": "platform/security-and-audit",
      "agent-chat": "ai-agent/chat-and-memory",
      "agent-definitions": "ai-agent/orchestration",
      "agent-automations": "ai-agent/automations-and-runs",
      "agent-metering": "ai-agent/metering-and-sandbox",
      scaffolding: "guides/scaffolding",
      "api-and-conventions": "guides/api-and-sdk",
      "frontend-and-ui": "guides/frontend-and-ui",
      "i18n-and-timezone": "guides/i18n-and-timezone",
      "downstream-customization": "guides/downstream-customization",
      "upgrade-and-migrations": "deployment/operations",
      observability: "deployment/observability",
      "realtime-sse": "platform/notices-and-realtime",
      "audit-and-crypto": "platform/security-and-audit",
      "system-monitor": "deployment/observability",
      "agent-runs": "ai-agent/automations-and-runs",
      "agent-knowledge": "ai-agent/orchestration",
      "agent-skills": "ai-agent/orchestration",
      "agent-mcp": "ai-agent/orchestration",
    };
    const expected = i18n.languages.flatMap((locale) => {
      const urls = docUrls(locale);
      const base = prefix(locale) + "/docs/";
      return Object.entries(moves).map(([from, to]) => {
        expect(urls).toContain(base + to);
        expect(urls).not.toContain(base + from);
        return `${base}${from} ${base}${to} 301`;
      });
    });
    const rules = readFileSync(path.join(WEB_ROOT, "public/_redirects"), "utf8")
      .trim()
      .split(/\r?\n/u);
    expect(rules.sort()).toEqual(expected.sort());
  });

  it.each(i18n.languages)("keeps all six sections and page order in %s", (locale) => {
    const { getDocNavigation, source } = getSource();
    const groups = expectedGroups(locale);
    const urls = docUrls(locale);
    expect(groups.map((group) => group.urls.length)).toEqual([3, 8, 5, 5, 5, 3]);
    expect(urls.map((url) => url.slice(prefix(locale).length))).toEqual(docUrls("zh-CN"));
    for (const { name, urls: section } of groups) {
      for (const url of section) {
        const nav = getDocNavigation(url, locale);
        const index = urls.indexOf(url);
        expect(nav.group).toBe(name);
        expect(nav.groupUrl).toBe(section[0]);
        expect(nav.previous?.url).toBe(urls[index - 1]);
        expect(nav.next?.url).toBe(urls[index + 1]);
        const page = source.getPageByUrl(url)!;
        const original = source.getPageByUrl(url.slice(prefix(locale).length))!;
        expect(page.data.icon, url).toBeTruthy();
        expect(page.data.icon).toBe(original.data.icon);
        expect(page.data.status).toBe(original.data.status);
      }
    }
  });

  // CI 冷启动的首轮验证需要编译当前语种的全部 MDX 页面。
  it.each(i18n.languages)(
    "validates compiled MDX and links in %s",
    { timeout: 30_000 },
    async (locale) => {
      const pages = getSource().source.getPages(locale);
      const expectedUrls = docUrls(locale);
      expect(pages.map((page) => page.url).sort()).toEqual(expectedUrls.toSorted());
      const images = readdirSync(path.join(WEB_ROOT, "public/docs")).map((name) => `/docs/${name}`);
      const validUrlSet = new Set([
        ...expectedUrls,
        ...images,
        `${prefix(locale)}/api-reference`,
        "/openapi.json",
      ]);

      for (const page of pages) {
        expect(page.data.title, `${page.url} missing title`).toBeTruthy();
        expect(page.data.description, `${page.url} missing description`).toBeTruthy();

        const markdown = await page.data.getText("processed");
        expect(markdown.trim().length, `${page.url} has empty markdown`).toBeGreaterThan(100);

        for (const href of extractMarkdownLinks(markdown)) {
          const target = new URL(href, siteUrl + page.url);
          if (target.origin !== new URL(siteUrl).origin) continue;
          expect(
            validUrlSet.has(target.pathname),
            `broken internal link "${href}" in ${page.url}`,
          ).toBe(true);
        }

        expect(markdown, `${page.url} used a noncanonical Chinese term`).not.toMatch(
          /账号|代入会话|代操作/u,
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
    const url = withBasePath(prefix(locale) + "/docs/deployment/static-docs.md");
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
    const llmsFullRes = await loadedSource.serveLlmsDocument(new Request(base + "llms-full.txt"));
    expect(llmsFullRes.status).toBe(200);
    const llmsFullTxt = await llmsFullRes.text();
    expectLlmsIndex(locale, llmsTxt, llmsFullTxt);

    for (const page of pages) {
      const mdPath = `${page.url}.md`;
      expect(llmsFiles).toContain(mdPath);

      const mdRes = await loadedSource.serveLlmsDocument(
        new Request(`http://localhost:3002${withBasePath(mdPath)}`),
      );
      expect(mdRes.status, `expected 200 for ${mdPath}`).toBe(200);
      const markdown = await mdRes.text();
      expectPageMarkdown(page, markdown, llmsFullTxt);
      expect(
        extractMarkdownLinks(markdown).every((url) => URL.canParse(url)),
        mdPath,
      ).toBe(true);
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
      "[Audit](./platform/security-and-audit) [Section](#section)",
      '[ref]: <../docs> "Docs"',
      example,
    ].join("\n\n");
    const page = "/en-US/docs/deployment";
    const base = siteUrl + withBasePath("/en-US/docs");
    expect(resolveMarkdownLinks(markdown, page)).toBe(
      [
        `[Audit](${base}/platform/security-and-audit) [Section](${base}/deployment#section)`,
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

  it("ships a version-pinned OpenAPI 3.1 static snapshot matching the root workspace version", () => {
    const { version } = JSON.parse(
      readFileSync(path.join(WEB_ROOT, "../../package.json"), "utf8"),
    ) as { version: string };
    const spec = JSON.parse(readFileSync(path.join(WEB_ROOT, "public/openapi.json"), "utf8")) as {
      openapi: string;
      info: { title: string; version: string };
      paths: Record<string, unknown>;
    };
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.title).toBe("Tenson API");
    expect(spec.info.version).toBe(version);
    expect(Object.keys(spec.paths).length).toBeGreaterThan(20);
  });
});
