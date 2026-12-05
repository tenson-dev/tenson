import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { createSearchAPI } from "fumadocs-core/search/server";
import { describe, expect, it } from "vitest";

import { appDescription, appName, docsRoute, zhCnTranslations } from "./shared";

const WEB_ROOT = path.resolve(import.meta.dirname, "../..");
const CONTENT_DOCS_DIR = path.join(WEB_ROOT, "content/docs");
const SRC_DIR = path.join(WEB_ROOT, "src");
const PUBLIC_OUTPUT_DIR = path.join(WEB_ROOT, ".output/public");

interface Frontmatter {
  title?: string;
  description?: string;
}

function parseFrontmatter(raw: string): { frontmatter: Frontmatter; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { frontmatter: {}, body: raw };
  }

  const frontmatter: Frontmatter = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const value = line
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (key === "title") frontmatter.title = value;
    if (key === "description") frontmatter.description = value;
  }

  return { frontmatter, body: match[2] };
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

function loadDocPages() {
  const meta = JSON.parse(readFileSync(path.join(CONTENT_DOCS_DIR, "meta.json"), "utf8")) as {
    title: string;
    pages: string[];
  };

  const mdxFiles = readdirSync(CONTENT_DOCS_DIR)
    .filter((name) => name.endsWith(".mdx"))
    .map((name) => name.replace(/\.mdx$/, ""))
    .sort();

  const docs = meta.pages.map((slug) => {
    const filePath = path.join(CONTENT_DOCS_DIR, `${slug}.mdx`);
    const raw = readFileSync(filePath, "utf8");
    const { frontmatter, body } = parseFrontmatter(raw);
    const url = slug === "index" ? docsRoute : `${docsRoute}/${slug}`;
    return { slug, filePath, url, raw, frontmatter, body };
  });

  return { meta, mdxFiles, docs };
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
    for (const forbidden of [
      "@workspace/db",
      "@workspace/auth",
      "@workspace/ui",
      "pg",
      "ioredis",
    ]) {
      expect(allDeps).not.toHaveProperty(forbidden);
    }
  });

  it("never imports backend/database/admin-ui modules or template placeholder GitHub links", () => {
    const forbiddenPatterns = [
      /(?:from|import\s*\()\s*["']@workspace\/db(?:\/[^"']*)?["']/,
      /(?:from|import\s*\()\s*["']@workspace\/auth(?:\/[^"']*)?["']/,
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

describe("apps/web Chinese branding, i18n, and docs content integrity", () => {
  it("provides Chinese branding and essential Fumadocs UI translations", () => {
    expect(appName).toBe("TanStack Admin");
    expect(appDescription).toContain("RBAC");
    expect(docsRoute).toBe("/docs");

    for (const key of [
      "Search",
      "No results found",
      "On this page",
      "Previous Page",
      "Next Page",
      "Copy Markdown",
      "Page Not Found",
      "Back to Home",
    ]) {
      expect(zhCnTranslations[key], `missing zh-CN translation for "${key}"`).toBeTruthy();
    }
  });

  it("keeps meta.json pages synchronized 1-to-1 with MDX docs and valid frontmatter", () => {
    const { meta, mdxFiles, docs } = loadDocPages();

    expect([...meta.pages].sort()).toEqual(mdxFiles);
    expect(docs.length).toBeGreaterThanOrEqual(7);

    const validUrls = new Set(docs.map((doc) => doc.url));

    for (const doc of docs) {
      expect(doc.frontmatter.title, `${doc.slug}.mdx missing title`).toBeTruthy();
      expect(doc.frontmatter.description, `${doc.slug}.mdx missing description`).toBeTruthy();
      expect(doc.body.trim().length, `${doc.slug}.mdx has empty body`).toBeGreaterThan(100);

      for (const match of doc.body.matchAll(/\]\((\/docs(?:\/[a-z0-9-]+)?)\)/g)) {
        const href = match[1];
        expect(validUrls.has(href), `broken internal doc link "${href}" in ${doc.slug}.mdx`).toBe(
          true,
        );
      }

      // Enforce GLOSSARY.md ("User" = 用户; avoid "账号" outside the explicit glossary avoid-list row).
      const linesOutsideAvoidRow = doc.body
        .split(/\r?\n/)
        .filter((line) => !line.includes("Account / 账号"))
        .join("\n");
      expect(linesOutsideAvoidRow, `${doc.slug}.mdx used forbidden term "账号"`).not.toContain(
        "账号",
      );
    }
  });

  it("configures /api/search with multilingual tokenization and matches real Chinese + English doc queries", async () => {
    const searchRouteSource = readFileSync(path.join(SRC_DIR, "routes/api/search.ts"), "utf8");
    expect(searchRouteSource).toContain('language: "multilingual"');

    const { docs } = loadDocPages();
    const searchApi = createSearchAPI("simple", {
      language: "multilingual",
      indexes: docs.map((doc) => ({
        title: doc.frontmatter.title ?? doc.slug,
        description: doc.frontmatter.description ?? "",
        url: doc.url,
        content: doc.body,
      })),
    });

    const queries = [
      { term: "数据范围", expectedUrl: "/docs/org-rbac-datascope" },
      { term: "权限快照", expectedUrl: "/docs/org-rbac-datascope" },
      { term: "模拟登录", expectedUrl: "/docs/auth-and-sessions" },
      { term: "ltree", expectedUrl: "/docs/org-rbac-datascope" },
      { term: "Cloudflare", expectedUrl: "/docs/deployment" },
      { term: "Scalar", expectedUrl: "/docs/api-and-conventions" },
    ];

    for (const { term, expectedUrl } of queries) {
      const results = await searchApi.search(term);
      expect(results.length, `expected search results for "${term}"`).toBeGreaterThan(0);
      expect(
        results.some((item) => item.url === expectedUrl),
        `expected "${term}" to match ${expectedUrl}, got ${results.map((r) => r.url).join(", ")}`,
      ).toBe(true);
    }
  });

  it("verifies prerendered static HTML, search index, and llms.txt outputs when built", () => {
    if (!existsSync(PUBLIC_OUTPUT_DIR)) {
      return;
    }

    const { docs } = loadDocPages();

    const homeHtml = readFileSync(path.join(PUBLIC_OUTPUT_DIR, "index.html"), "utf8");
    expect(homeHtml).toContain('lang="zh-CN"');
    expect(homeHtml).toContain(appName);

    for (const doc of docs) {
      const htmlPath =
        doc.slug === "index"
          ? path.join(PUBLIC_OUTPUT_DIR, "docs/index.html")
          : path.join(PUBLIC_OUTPUT_DIR, "docs", doc.slug, "index.html");
      const mdPath =
        doc.slug === "index"
          ? path.join(PUBLIC_OUTPUT_DIR, "docs.md")
          : path.join(PUBLIC_OUTPUT_DIR, "docs", `${doc.slug}.md`);

      expect(existsSync(htmlPath), `missing prerendered HTML: ${htmlPath}`).toBe(true);
      expect(existsSync(mdPath), `missing prerendered Markdown: ${mdPath}`).toBe(true);
      expect(readFileSync(htmlPath, "utf8")).toContain(doc.frontmatter.title ?? "");
    }

    const searchIndexRaw = readFileSync(path.join(PUBLIC_OUTPUT_DIR, "api/search"), "utf8");
    const searchIndex = JSON.parse(searchIndexRaw) as { type: string };
    expect(searchIndex.type).toBe("advanced");

    const llmsTxt = readFileSync(path.join(PUBLIC_OUTPUT_DIR, "llms.txt"), "utf8");
    const llmsFullTxt = readFileSync(path.join(PUBLIC_OUTPUT_DIR, "llms-full.txt"), "utf8");
    expect(llmsTxt).toContain("/docs/getting-started.md");
    expect(llmsFullTxt).toContain("Data Scope");
    expect(llmsFullTxt).toContain("Authorization Snapshot");
  });
});
