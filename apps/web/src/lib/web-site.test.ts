import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { createFromSource } from "fumadocs-core/search/server";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { createServer, createServerModuleRunner, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { i18n, type Locale, prefix } from "../i18n/config";
import { messages } from "../i18n/messages";
import { ui } from "../i18n/ui";
import { appName, docsRoute, localAdminUrl, localApiReferenceUrl } from "./shared";
import type * as sourceModule from "./source";

const WEB_ROOT = path.resolve(import.meta.dirname, "../..");
const CONTENT_DOCS_DIR = path.join(WEB_ROOT, "content/docs");
const SRC_DIR = path.join(WEB_ROOT, "src");
const PUBLIC_OUTPUT_DIR = path.join(WEB_ROOT, ".output/public");

function docUrls(locale: Locale) {
  const meta = JSON.parse(readFileSync(path.join(CONTENT_DOCS_DIR, "meta.json"), "utf8")) as {
    pages: string[];
  };
  const base = prefix(locale) + docsRoute;
  return meta.pages
    .filter((entry) => !entry.startsWith("---"))
    .map((slug) => (slug === "index" ? base : base + "/" + slug));
}

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(fullPath));
    } else if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !entry.name.endsWith(".test.ts") &&
      entry.name !== "routeTree.gen.ts"
    ) {
      files.push(fullPath);
    }
  }
  return files;
}

describe("apps/web architecture boundaries (ADR-0001 / ADR-0007)", () => {
  it("declares web package without backend, database, or admin UI dependencies", () => {
    const pkg = JSON.parse(readFileSync(path.join(WEB_ROOT, "package.json"), "utf8")) as {
      name: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    expect(pkg.name).toBe("web");

    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const forbidden of ["@workspace/db", "@workspace/ui", "pg", "ioredis"]) {
      expect(allDeps).not.toHaveProperty(forbidden);
    }
  });

  it("never imports backend/database/admin-ui modules or template placeholder GitHub links", () => {
    const forbiddenPatterns = [
      /(?:from|import\s*\()\s*["']@workspace\/db(?:\/[^"']*)?["']/,
      /(?:from|import\s*\()\s*["']@workspace\/ui(?:\/[^"']*)?["']/,
      /(?:from|import\s*\()\s*["']pg["']/,
      /(?:from|import\s*\()\s*["']ioredis["']/,
      /fuma-nama\/fumadocs/,
    ];

    for (const filePath of collectSourceFiles(SRC_DIR)) {
      const content = readFileSync(filePath, "utf8");
      for (const pattern of forbiddenPatterns) {
        expect(content, `${path.relative(WEB_ROOT, filePath)} matched ${pattern}`).not.toMatch(
          pattern,
        );
      }
    }
  });
});

describe("apps/web localized docs, Markdown, search and navigation", () => {
  let viteServer: ViteDevServer | undefined;
  let moduleRunner: ReturnType<typeof createServerModuleRunner> | undefined;
  let loadedSource: typeof sourceModule;

  beforeAll(async () => {
    viteServer = await createServer({
      root: WEB_ROOT,
      configFile: false,
      // The MDX test server uses different plugins. Keep its dependency cache separate from vite dev.
      cacheDir: "node_modules/.vite/web-site-test",
      logLevel: "silent",
      plugins: [fumadocsMdx()],
      resolve: { tsconfigPaths: true },
      server: { middlewareMode: true },
      appType: "custom",
    });
    moduleRunner = createServerModuleRunner(viteServer.environments.ssr);
    loadedSource = await moduleRunner.import<typeof sourceModule>(
      path.join(WEB_ROOT, "src/lib/source.ts"),
    );
  });

  afterAll(async () => {
    await moduleRunner?.close();
    await viteServer?.close();
  });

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

  // The first pass compiles every MDX page through Vite on a cold CI worker.
  it.each(i18n.languages)(
    "validates compiled MDX and links in %s",
    { timeout: 30_000 },
    async (locale) => {
      const pages = loadedSource.source.getPages(locale);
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

        // Enforce GLOSSARY.md ("User" = 用户; avoid "账号" outside the explicit glossary avoid-list row).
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

  it("exports an advanced multilingual search index and scopes results to the requested locale", async () => {
    const searchRouteSource = readFileSync(path.join(SRC_DIR, "routes/api/search.ts"), "utf8");
    expect(searchRouteSource).toContain('language: "multilingual"');

    const searchServer = createFromSource(loadedSource.source, {
      language: "multilingual",
    });

    const staticResponse = await searchServer.staticGET();
    expect(staticResponse.status).toBe(200);
    const exported = (await staticResponse.json()) as { type: string };
    expect(exported.type).toBe("advanced");

    for (const [locale, term] of [
      ["zh-CN", "数据范围"],
      ["en-US", "Authorization Snapshots"],
      ["ja-JP", "データ範囲"],
    ] as const) {
      const results = await searchServer.search(term, { locale });
      expect(
        results.some((item) => item.url.startsWith(prefix(locale) + "/docs/org-rbac-datascope")),
      ).toBe(true);
      expect(results.every((item) => item.url.startsWith(prefix(locale) + "/docs"))).toBe(true);
    }
    const queries = [
      { term: "数据范围", expectedUrlPrefix: "/docs/org-rbac-datascope" },
      { term: "权限快照", expectedUrlPrefix: "/docs/org-rbac-datascope" },
      { term: "模拟登录", expectedUrlPrefix: "/docs/auth-and-sessions" },
      { term: "ltree", expectedUrlPrefix: "/docs/org-rbac-datascope" },
      { term: "Cloudflare", expectedUrlPrefix: "/docs/deployment" },
      { term: "Scalar", expectedUrlPrefix: "/docs/api-and-conventions" },
      { term: "数据字典", expectedUrlPrefix: "/docs/dicts-and-configs" },
      { term: "系统参数", expectedUrlPrefix: "/docs/dicts-and-configs" },
      { term: "Tiptap", expectedUrlPrefix: "/docs/notices-and-richtext" },
      { term: "审计日志", expectedUrlPrefix: "/docs/audit-and-crypto" },
      { term: "Idempotency-Key", expectedUrlPrefix: "/docs/api-security" },
      { term: "DataTable", expectedUrlPrefix: "/docs/frontend-and-ui" },
      { term: "use-intl", expectedUrlPrefix: "/docs/i18n-and-timezone" },
      { term: "实体翻译", expectedUrlPrefix: "/docs/i18n-and-timezone" },
      { term: "RealtimeEventHub", expectedUrlPrefix: "/docs/realtime-sse" },
    ];

    for (const { term, expectedUrlPrefix } of queries) {
      const results = await searchServer.search(term);
      expect(results.length, `expected search results for "${term}"`).toBeGreaterThan(0);
      expect(
        results.some((item) => item.url.startsWith(expectedUrlPrefix)),
        `expected "${term}" to match ${expectedUrlPrefix}, got ${results.map((r) => r.url).join(", ")}`,
      ).toBe(true);
    }
  });

  it.each(i18n.languages)(
    "prerenders the home page and full documentation tree in %s",
    (locale) => {
      if (!existsSync(PUBLIC_OUTPUT_DIR)) return;

      const base = prefix(locale);
      const read = (file: string) => readFileSync(path.join(PUBLIC_OUTPUT_DIR, file), "utf8");
      const lang = 'lang="' + locale + '"';
      const labels = ui[locale];
      const home = read(base + "/index.html");
      expect(home).toContain(lang);
      expect(home).toContain(appName);
      expect(home).toContain(labels["Search(search trigger)"]);
      expect(home).toContain(labels["Choose a language(language switcher)"]);
      expect(home).toContain(localAdminUrl);
      expect(home).toContain(localApiReferenceUrl);
      expect(home).toContain(messages[locale].scopes);
      expect(home).toContain("pnpm dev");

      const overview = read(base + docsRoute + "/index.html");
      expect(overview).toContain(labels["Skip to Content(skip link)"]);
      expect(overview).toContain(labels["On this page(table of contents)"]);
      expect(overview).toContain(labels["Copy Markdown(page actions)"]);
      expect(overview).toContain(labels["Search(search trigger)"]);
      const sidebar = overview.match(/<aside id="nd-sidebar"[\s\S]*?<\/aside>/)?.[0];
      expect(sidebar).toBeDefined();
      const links = Array.from(sidebar?.matchAll(/href="([^"]+)"/g) ?? [], (match) => match[1]);
      const pages = loadedSource.source.getPages(locale);
      expect(links).toEqual(docUrls(locale));
      const index = read(base + "/llms.txt");
      const full = read(base + "/llms-full.txt");
      for (const page of pages) {
        expect(sidebar).toContain(page.data.title);
        expect(read(page.url + "/index.html")).toContain(lang);
        expect(read(page.url + ".md")).toContain(page.data.title);
        expect(index).toContain(page.url + ".md");
        expect(full).toContain(page.data.title);
      }
    },
  );

  it("renders the Chinese sidebar groups and static search index when built", () => {
    if (!existsSync(PUBLIC_OUTPUT_DIR)) return;
    const docsHomeHtml = readFileSync(path.join(PUBLIC_OUTPUT_DIR, "docs/index.html"), "utf8");
    expect(docsHomeHtml).toContain("快速上手");
    expect(docsHomeHtml).toContain("身份、权限与安全");
    expect(docsHomeHtml).toContain("核心业务与运维");
    expect(docsHomeHtml).toContain("工程规范与部署");
    expect(docsHomeHtml).not.toContain(">On this page<");
    expect(docsHomeHtml).not.toContain(">Copy Markdown<");
    expect(docsHomeHtml).not.toContain(">Skip to Content<");

    const searchIndex = JSON.parse(
      readFileSync(path.join(PUBLIC_OUTPUT_DIR, "api/search"), "utf8"),
    ) as { type: string };
    expect(searchIndex.type).toBe("advanced");
  });

  it("prerenders article metadata, fenced code languages, and Markdown navigation", () => {
    if (!existsSync(PUBLIC_OUTPUT_DIR)) return;

    const readOutput = (file: string) => readFileSync(path.join(PUBLIC_OUTPUT_DIR, file), "utf8");
    const security = readOutput("docs/api-security/index.html");
    const header = security.match(/<header class="doc-header">([\s\S]*?)<\/header>/)?.[1];
    expect(header).toContain("身份、权限与安全");
    expect(header).toContain('class="doc-status" data-status="updated"');
    expect(security).toContain('class="doc-code-language">TSX</span>');
    expect(security).toContain('class="doc-code-language">TEXT</span>');

    const deployment = readOutput("docs/deployment/index.html");
    for (const language of ["BASH", "NGINX", "DOTENV"]) {
      expect(deployment).toContain(`class="doc-code-language">${language}</span>`);
    }

    const overview = readOutput("docs.md");
    expect(overview).toContain("### 快速上手");
    expect(overview).toContain("[快速开始](/docs/getting-started)");
    expect(overview).not.toMatch(/<\/?Cards?\b/);
  });
});
