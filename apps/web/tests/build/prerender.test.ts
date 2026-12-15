import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { i18n, prefix } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import { ui } from "@/i18n/ui";
import { appName, docsRoute, localAdminUrl, localApiReferenceUrl } from "@/lib/shared";

import { docUrls, useDocsSource, WEB_ROOT } from "../support/docs";
import { expectSearchIndex } from "../support/search";

const PUBLIC_OUTPUT_DIR = path.join(WEB_ROOT, ".output/public");

function readOutput(file: string) {
  return readFileSync(path.join(PUBLIC_OUTPUT_DIR, file), "utf8");
}

describe("apps/web localized docs, Markdown, search and navigation", () => {
  const getSource = useDocsSource();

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
      expect(home).toContain(localAdminUrl);
      expect(home).toContain(localApiReferenceUrl);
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
      expect(links).toEqual(docUrls(locale));
      const index = readOutput(base + "/llms.txt");
      const full = readOutput(base + "/llms-full.txt");
      for (const page of pages) {
        expect(sidebar).toContain(page.data.title);
        expect(readOutput(page.url + "/index.html")).toContain(lang);
        expect(readOutput(page.url + ".md")).toContain(page.data.title);
        expect(index).toContain(page.url + ".md");
        expect(full).toContain(page.data.title);
      }
    },
  );

  it("renders the Chinese sidebar groups and static search index when built", async () => {
    const docsHomeHtml = readOutput("docs/index.html");
    expect(docsHomeHtml).toContain("快速上手");
    expect(docsHomeHtml).toContain("身份、权限与安全");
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
    for (const language of ["BASH", "NGINX", "DOTENV"]) {
      expect(deployment).toContain(`class="doc-code-language">${language}</span>`);
    }

    const overview = readOutput("docs.md");
    expect(overview).toContain("### 快速上手");
    expect(overview).toContain("[快速开始](/docs/getting-started)");
    expect(overview).not.toMatch(/<\/?Cards?\b/);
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
