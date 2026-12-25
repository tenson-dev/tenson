import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { i18n, prefix } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import { ui } from "@/i18n/ui";
import { normalizeBasePath, withBasePath } from "@/lib/base-path";
import { extractRootRelativeMarkdownLinks } from "@/lib/markdown-links";
import { appName, docsRoute, adminUrl, apiReferenceUrl, repositoryUrl } from "@/lib/shared";

import { docUrls, useDocsSource, WEB_ROOT } from "../support/docs";
import { expectSearchIndex } from "../support/search";

const PUBLIC_OUTPUT_DIR = path.join(WEB_ROOT, ".output/public");
const configuredBasePath = normalizeBasePath(process.env.VITE_BASE_PATH);

function readOutput(file: string) {
  return readFileSync(path.join(PUBLIC_OUTPUT_DIR, file), "utf8");
}

function expectOutputRefResolves(sourceFile: string, ref: string) {
  if (configuredBasePath) {
    expect(
      ref === configuredBasePath || ref.startsWith(`${configuredBasePath}/`),
      `${sourceFile} unprefixed ref: ${ref}`,
    ).toBe(true);
  }
  const stripped = (configuredBasePath ? ref.slice(configuredBasePath.length) : ref)
    .split("#")[0]!
    .split("?")[0]!
    .replace(/^\/+/u, "");
  const targetExists =
    stripped === ""
      ? existsSync(path.join(PUBLIC_OUTPUT_DIR, "index.html"))
      : existsSync(path.join(PUBLIC_OUTPUT_DIR, stripped)) ||
        existsSync(path.join(PUBLIC_OUTPUT_DIR, stripped, "index.html"));
  expect(targetExists, `${sourceFile} missing target for ${ref}`).toBe(true);
}

describe("apps/web localized docs, Markdown, search and navigation", () => {
  const getSource = useDocsSource();

  it("ships the Cloudflare Pages JSON response header for the static search index", () => {
    expect(readOutput("_headers")).toMatch(
      /^\/api\/search\r?\n[ \t]+Content-Type: application\/json; charset=utf-8$/mu,
    );
  });

  it.each(i18n.languages)(
    "prerenders the home page and full documentation tree in %s",
    (locale) => {
      const base = prefix(locale);
      const lang = 'lang="' + locale + '"';
      const labels = ui[locale];
      const home = readOutput(base + "/index.html");
      expect(home).toContain(lang);
      expect(home).toContain(appName);
      expect(home).toContain(labels["Search(search trigger)"]);
      expect(home).toContain(labels["Choose a language(language switcher)"]);
      expect(home).toContain(`href="${repositoryUrl}"`);
      if (adminUrl) expect(home).toContain(`href="${adminUrl}"`);
      else expect(home).not.toContain('href="http://localhost:3000');
      const apiLink =
        apiReferenceUrl ?? withBasePath(base + "/docs/api-and-conventions", configuredBasePath);
      expect(home).toContain(`href="${apiLink}"`);
      expect(home).toContain(messages[locale].agentHeading);
      for (const slug of [
        "ai-agent",
        "agent-knowledge",
        "agent-metering",
        "deployment",
        "scaffolding",
      ]) {
        expect(home).toContain(
          `href="${withBasePath(base + "/docs/" + slug, configuredBasePath)}"`,
        );
      }
      expect(home).toContain(messages[locale].scopes);
      expect(home).toContain("pnpm dev");

      const overview = readOutput(base + docsRoute + "/index.html");
      expect(overview).toContain(labels["Skip to Content(skip link)"]);
      expect(overview).toContain(labels["On this page(table of contents)"]);
      expect(overview).toContain(labels["Copy Markdown(page actions)"]);
      expect(overview).toContain(labels["Search(search trigger)"]);
      const sidebar = overview.match(/<aside id="nd-sidebar"[\s\S]*?<\/aside>/)?.[0];
      expect(sidebar).toBeDefined();
      const links = Array.from(sidebar?.matchAll(/href="([^"]+)"/g) ?? [], (match) => match[1]);
      const pages = getSource().source.getPages(locale);
      expect(links).toEqual(docUrls(locale).map((url) => withBasePath(url, configuredBasePath)));
      const index = readOutput(base + "/llms.txt");
      const full = readOutput(base + "/llms-full.txt");
      const indexLinks = extractRootRelativeMarkdownLinks(index);
      expect(indexLinks).toEqual(
        docUrls(locale).map((url) => withBasePath(`${url}.md`, configuredBasePath)),
      );
      for (const href of indexLinks) {
        expectOutputRefResolves(base + "/llms.txt", href);
      }

      const fullLinks = extractRootRelativeMarkdownLinks(full);
      expect(fullLinks.length).toBeGreaterThan(0);
      for (const href of new Set(fullLinks)) {
        expectOutputRefResolves(base + "/llms-full.txt", href);
      }

      for (const page of pages) {
        expect(sidebar).toContain(page.data.title);
        expect(readOutput(page.url + "/index.html")).toContain(lang);
        const pageMarkdown = readOutput(page.url + ".md");
        expect(pageMarkdown).toContain(
          `# ${page.data.title} (${withBasePath(page.url, configuredBasePath)})`,
        );
        for (const href of new Set(extractRootRelativeMarkdownLinks(pageMarkdown))) {
          expectOutputRefResolves(page.url + ".md", href);
        }
        expect(index).toContain(withBasePath(`${page.url}.md`, configuredBasePath));
        expect(full).toContain(
          `# ${page.data.title} (${withBasePath(page.url, configuredBasePath)})`,
        );
      }
    },
  );

  it("renders the Chinese sidebar groups and static search index when built", async () => {
    const docsHomeHtml = readOutput("docs/index.html");
    expect(docsHomeHtml).toContain("快速上手");
    expect(docsHomeHtml).toContain("身份、权限与安全");
    expect(docsHomeHtml).toContain("AI 智能体");
    expect(docsHomeHtml).toContain("核心业务与运维");
    expect(docsHomeHtml).toContain("工程规范与部署");
    expect(docsHomeHtml).not.toContain(">On this page<");
    expect(docsHomeHtml).not.toContain(">Copy Markdown<");
    expect(docsHomeHtml).not.toContain(">Skip to Content<");

    await expectSearchIndex(readOutput("api/search"));
  });

  it("prerenders article metadata, fenced code languages, and Markdown navigation", () => {
    const security = readOutput("docs/api-security/index.html");
    const header = security.match(/<header class="doc-header">([\s\S]*?)<\/header>/)?.[1];
    expect(header).toContain("身份、权限与安全");
    expect(header).toContain('class="doc-status" data-status="updated"');
    expect(security).toContain('class="doc-code-language">TSX</span>');
    expect(security).toContain('class="doc-code-language">TEXT</span>');

    const deployment = readOutput("docs/deployment/index.html");
    for (const language of ["BASH", "NGINX"]) {
      expect(deployment).toContain(`class="doc-code-language">${language}</span>`);
    }

    const upgrades = readOutput("docs/upgrade-and-migrations/index.html");
    expect(upgrades).toContain('class="doc-code-language">BASH</span>');

    const overview = readOutput("docs.md");
    expect(overview).toContain("### 快速上手");
    expect(overview).toContain(
      `[快速开始](${withBasePath("/docs/getting-started", configuredBasePath)})`,
    );
    expect(overview).not.toMatch(/<\/?Cards?\b/);
  });

  it("resolves every root-relative asset and navigation URL against the configured base path", () => {
    for (const htmlFile of [
      "index.html",
      "docs/index.html",
      "en-US/docs/index.html",
      "ja-JP/docs/index.html",
    ]) {
      const html = readOutput(htmlFile);
      const refs = Array.from(html.matchAll(/(?:href|src)="(\/[^"]*)"/g), (match) => match[1]!);
      expect(refs.length, htmlFile).toBeGreaterThan(0);

      for (const ref of new Set(refs)) {
        expectOutputRefResolves(htmlFile, ref);
      }
    }

    const staticCacheDir = path.join(PUBLIC_OUTPUT_DIR, "__tsr/staticServerFnCache");
    expect(existsSync(staticCacheDir)).toBe(true);
    expect(
      readdirSync(staticCacheDir).filter((file) => file.endsWith(".json")).length,
    ).toBeGreaterThan(0);

    if (configuredBasePath) {
      const jsFiles = readdirSync(path.join(PUBLIC_OUTPUT_DIR, "assets")).filter((file) =>
        file.endsWith(".js"),
      );
      const staticFnChunk = jsFiles
        .map((file) => readOutput(path.join("assets", file)))
        .find((content) => content.includes("/__tsr/staticServerFnCache/"));
      expect(staticFnChunk).toBeDefined();
      const assetsBundle = jsFiles.map((file) => readOutput(path.join("assets", file))).join("\n");
      expect(assetsBundle).toContain(configuredBasePath);
    }
  });

  it("prerenders static /404.html, /sitemap.xml, canonical, Open Graph, and absolute hrefLang metadata", () => {
    const notFoundHtml = readOutput("404.html");
    expect(notFoundHtml).toContain("404");
    expect(notFoundHtml).toContain("noindex, follow");

    const sitemapXml = readOutput("sitemap.xml");
    expect(sitemapXml).toContain("<urlset");
    expect(sitemapXml).toContain("<loc>https://");
    expect(sitemapXml).toContain('hreflang="x-default"');
    expect(sitemapXml).toContain("/docs/downstream-customization");

    const homeHtml = readOutput("index.html");
    expect(homeHtml).toContain('rel="canonical" href="https://');
    expect(homeHtml).toContain('property="og:title"');
    expect(homeHtml).toContain('property="og:url" content="https://');
    expect(homeHtml).toContain('rel="alternate" hrefLang="x-default" href="https://');
  });
});
