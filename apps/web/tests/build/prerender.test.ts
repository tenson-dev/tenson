import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { i18n, prefix } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import { ui } from "@/i18n/ui";
import { normalizeBasePath, withBasePath } from "@/lib/base-path";
import { extractMarkdownLinks } from "@/lib/markdown-links";
import {
  appName,
  docsRoute,
  adminUrl,
  apiReferenceUrl,
  repositoryUrl,
  siteUrl,
} from "@/lib/shared";

import { docUrls, useDocsSource, WEB_ROOT } from "../support/docs";
import { expectLlmsIndex, expectPageMarkdown } from "../support/llms";
import { expectSearchIndex } from "../support/search";

const PUBLIC_OUTPUT_DIR = path.join(WEB_ROOT, ".output/public");
const configuredBasePath = normalizeBasePath(process.env.VITE_BASE_PATH);

function readOutput(file: string) {
  return readFileSync(path.join(PUBLIC_OUTPUT_DIR, file), "utf8");
}

function expectOutputRefResolves(sourceFile: string, ref: string) {
  const { pathname, hash } = new URL(ref, siteUrl);
  expect(
    pathname === configuredBasePath || pathname.startsWith(`${configuredBasePath}/`),
    `${sourceFile} unprefixed ref: ${ref}`,
  ).toBe(true);
  const stripped = pathname.slice(configuredBasePath.length).replace(/^\/+/, "");
  const htmlFile = path.join(stripped, "index.html");
  const targetExists =
    existsSync(path.join(PUBLIC_OUTPUT_DIR, htmlFile)) ||
    (stripped !== "" && existsSync(path.join(PUBLIC_OUTPUT_DIR, stripped)));
  expect(targetExists, `${sourceFile} missing target for ${ref}`).toBe(true);
  if (!hash) return;
  const id = decodeURIComponent(hash.slice(1));
  expect(
    readOutput(htmlFile).includes(` id="${id}"`),
    `${sourceFile} missing anchor for ${ref}`,
  ).toBe(true);
}

function expectMarkdownLinks(file: string, markdown: string) {
  const links = extractMarkdownLinks(markdown);
  for (const href of new Set(links)) {
    const url = new URL(href);
    if (url.origin === new URL(siteUrl).origin) expectOutputRefResolves(file, href);
  }
  return links;
}

function expectMachineAlternate(html: string, file: string, type: string) {
  const head = html.slice(0, html.indexOf("</head>"));
  const tags = head.match(/<link\b[^>]+>/gu)?.filter((tag) => tag.includes(`type="${type}"`));
  expect(tags, file).toHaveLength(1);
  expect(tags?.[0]).toContain('rel="alternate"');
  expect(tags?.[0]).toContain(`href="${siteUrl}${withBasePath(file, configuredBasePath)}"`);
  if (type !== "text/plain") return;
  expect(tags?.[0]).toContain('title="llms.txt"');
}

describe("apps/web localized docs, Markdown, search and navigation", () => {
  const getSource = useDocsSource();

  it("mounts both sides of each permanent redirect under the site prefix", () => {
    const rules = readFileSync(path.join(WEB_ROOT, "public/_redirects"), "utf8")
      .trim()
      .split(/\r?\n/u);
    expect(readOutput("_redirects").trim().split(/\r?\n/u)).toEqual(
      rules.map((rule) => {
        const [from, to] = rule.split(" ");
        return `${configuredBasePath}${from} ${configuredBasePath}${to} 301`;
      }),
    );
  });

  it("sets Cloudflare Pages media types and noindex only on machine endpoints", () => {
    const rules = readOutput("_headers")
      .trim()
      .split(/\r?\n\r?\n/u)
      .map((block) => {
        const [pathname, ...lines] = block.split(/\r?\n/u);
        // Pages 只允许一个 *，同一路径命中的多条规则会合并响应头。
        expect(pathname).not.toMatch(/\*.*\*/u);
        return { pattern: new URLPattern({ pathname }), lines: lines.map((line) => line.trim()) };
      });
    function headers(file: string) {
      const pathname = withBasePath(file, configuredBasePath);
      return rules
        .flatMap((rule) => (rule.pattern.test({ pathname }) ? rule.lines : []))
        .filter((line) => /^(Content-Type|X-Robots-Tag):/iu.test(line))
        .sort();
    }
    const noindex = "X-Robots-Tag: noindex";
    expect(headers("/api/search")).toEqual([
      "Content-Type: application/json; charset=utf-8",
      noindex,
    ]);
    expect(headers("/openapi.json")).toEqual([
      "Content-Type: application/json; charset=utf-8",
      noindex,
    ]);
    expect(headers("/__tsr/staticServerFnCache/example.json")).toEqual([noindex]);
    for (const locale of i18n.languages) {
      expect(headers(prefix(locale) || "/")).toEqual([]);
      expect(headers(prefix(locale) + "/api-reference")).toEqual([]);
      for (const file of ["/llms.txt", "/llms-full.txt"]) {
        expect(headers(prefix(locale) + file)).toEqual([
          "Content-Type: text/plain; charset=utf-8",
          noindex,
        ]);
      }
      for (const url of docUrls(locale)) {
        expect(headers(url), url).toEqual([]);
        expect(headers(url + ".md"), url).toEqual([
          "Content-Type: text/markdown; charset=utf-8",
          noindex,
        ]);
      }
    }
  });

  it.each(i18n.languages)("links every equivalent Locale route in the %s header", (locale) => {
    for (const route of ["", "/api-reference", ...docUrls("zh-CN")]) {
      const file = prefix(locale) + route + "/index.html";
      const header = readOutput(file).match(/<header\b[^>]*>[\s\S]*?<\/header>/u)?.[0];
      const links = header?.match(/<a\b[^>]* hreflang="[^"]+"[^>]*>/giu);
      expect(links, file).toHaveLength(i18n.languages.length);
      for (const target of i18n.languages) {
        const href = withBasePath(prefix(target) + route || "/", configuredBasePath);
        const link = links?.find((tag) => tag.match(/ hreflang="([^"]+)"/iu)?.[1] === target);
        expect(link, file).toContain(` href="${href}"`);
      }
    }
  });

  it("links localized homepages from the unlocalized 404 header", () => {
    const header = readOutput("404.html").match(/<header\b[^>]*>[\s\S]*?<\/header>/u)?.[0];
    const links = header?.match(/<a\b[^>]* hreflang="[^"]+"[^>]*>/giu);
    expect(links).toHaveLength(i18n.languages.length);
    for (const target of i18n.languages) {
      const href = withBasePath(prefix(target) || "/", configuredBasePath);
      const link = links?.find((tag) => tag.match(/ hreflang="([^"]+)"/iu)?.[1] === target);
      expect(link).toContain(` href="${href}"`);
    }
  });

  it.each(i18n.languages)("prerenders all six docs groups on the %s homepage", (locale) => {
    const html = readOutput(prefix(locale) + "/index.html");
    const directory = html.match(/<[^>]+ id="dir-list"[^>]*>([\s\S]*?)<\/section>/u)?.[1];
    const links = Array.from(
      directory?.matchAll(/<a\b[^>]* href="([^"]+)"/gu) ?? [],
      (match) => match[1],
    );
    expect(links).toEqual(docUrls(locale).map((url) => withBasePath(url, configuredBasePath)));
    expect(directory?.match(/ hidden(?:="")?(?=[\s>])/gu)).toHaveLength(5);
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
      const adminLink = adminUrl ? `href="${adminUrl}"` : 'href="http://localhost:3000';
      expect(home.includes(adminLink)).toBe(Boolean(adminUrl));
      const apiLink = apiReferenceUrl ?? withBasePath(base + "/api-reference", configuredBasePath);
      expect(home).toContain(`href="${apiLink}"`);
      const apiRefHtml = readOutput(base + "/api-reference/index.html");
      expect(apiRefHtml).toContain(lang);
      expect(apiRefHtml).toContain(messages[locale].apiRefReadOnly);
      expect(apiRefHtml).toContain(`href="${withBasePath("/openapi.json", configuredBasePath)}"`);
      expect(apiRefHtml).toContain(
        `href="${withBasePath(base + "/docs/guides/api-and-sdk", configuredBasePath)}"`,
      );
      expect(home).toContain(messages[locale].agentHeading);
      for (const slug of [
        "ai-agent",
        "ai-agent/orchestration",
        "ai-agent/metering-and-sandbox",
        "deployment",
        "guides/scaffolding",
      ]) {
        expect(home).toContain(
          `href="${withBasePath(base + "/docs/" + slug, configuredBasePath)}"`,
        );
      }
      expect(home).toContain(messages[locale].scopes);
      expect(home).toContain("pnpm dev");

      const hosting = readOutput(base + "/docs/deployment/static-docs.md");
      for (const term of ["git fetch --unshallow", "/sitemap.xml", "<lastmod>", "lastModified"]) {
        expect(hosting).toContain(term);
      }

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
      expectLlmsIndex(locale, index, full);
      expectMarkdownLinks(base + "/llms.txt", index);
      const fullLinks = expectMarkdownLinks(base + "/llms-full.txt", full);
      expect(fullLinks.length).toBeGreaterThan(0);
      expectMachineAlternate(home, base + "/llms.txt", "text/plain");

      for (const page of pages) {
        expect(sidebar).toContain(page.data.title);
        const html = readOutput(page.url + "/index.html");
        expect(html).toContain(lang);
        for (const [, href] of html.matchAll(/href="(\/[^"]+#[^"]+)"/gu)) {
          expectOutputRefResolves(page.url, href!);
        }
        expectMachineAlternate(html, page.url + ".md", "text/markdown");
        const pageMarkdown = readOutput(page.url + ".md");
        expectPageMarkdown(page, pageMarkdown, full);
        expectMarkdownLinks(page.url + ".md", pageMarkdown);
      }
    },
  );

  it.each(i18n.languages)("highlights the parent section on nested pages in %s", (locale) => {
    const base = prefix(locale) + docsRoute;
    for (const slug of ["ai-agent/orchestration", "deployment/operations"]) {
      const html = readOutput(`${base}/${slug}/index.html`);
      const nav = html.match(/<nav class="selection-line"[^>]*>([\s\S]*?)<\/nav>/u)?.[1];
      const active = nav?.match(/<a\b[^>]*aria-current="page"[^>]*>/gu);
      expect(active).toHaveLength(1);
      const target = withBasePath(base, configuredBasePath);
      expect(active?.[0]).toContain(`href="${target}"`);
    }
  });

  it("renders the Chinese sidebar groups and static search index when built", async () => {
    const docsHomeHtml = readOutput("docs/index.html");
    expect(docsHomeHtml).toContain("快速上手");
    expect(docsHomeHtml).toContain("核心平台");
    expect(docsHomeHtml).toContain("AI 智能体");
    expect(docsHomeHtml).toContain("开发指南");
    expect(docsHomeHtml).toContain("自托管与运维");
    expect(docsHomeHtml).toContain("参考手册");
    expect(docsHomeHtml).not.toContain(">On this page<");
    expect(docsHomeHtml).not.toContain(">Copy Markdown<");
    expect(docsHomeHtml).not.toContain(">Skip to Content<");

    await expectSearchIndex(readOutput("api/search"));
  });

  it("prerenders article metadata, fenced code languages, and Markdown navigation", () => {
    const security = readOutput("docs/platform/security-and-audit/index.html");
    const header = security.match(/<header class="doc-header">([\s\S]*?)<\/header>/)?.[1];
    expect(header).toContain("核心平台");
    expect(header).not.toContain(".mdx");
    expect(header).not.toContain('class="doc-status"');
    expect(readOutput("docs/guides/frontend-and-ui/index.html")).toContain(
      'class="doc-code-language">TSX</span>',
    );
    expect(security).toContain('class="doc-code-language">TEXT</span>');

    const deployment = readOutput("docs/deployment/index.html");
    expect(deployment).toContain('class="doc-code-language">BASH</span>');
    expect(readOutput("docs/deployment/static-docs/index.html")).toContain(
      'class="doc-code-language">NGINX</span>',
    );

    const upgrades = readOutput("docs/deployment/operations/index.html");
    expect(upgrades).toContain('class="doc-code-language">BASH</span>');

    for (const [page, asset] of [
      ["docs", "showcase-agent-hitl.png"],
      ["docs/platform/auth-and-sessions", "showcase-users-rbac.png"],
      ["docs/ai-agent/metering-and-sandbox", "showcase-agent-metering.png"],
      ["docs/platform/rbac-and-data-scope", "showcase-dark-governance.png"],
    ] as const) {
      const src = withBasePath(`/docs/${asset}`, configuredBasePath);
      expect(readOutput(`${page}/index.html`)).toContain(`src="${src}"`);
      expectOutputRefResolves(page, src);
      expect(readOutput(`${page}.md`)).toContain(siteUrl + src);
    }

    const frontend = readOutput("docs/guides/frontend-and-ui.md");
    expect(frontend).not.toContain("<TypeTable");
    expect(frontend).toContain("onViewStateChange");

    const deploymentMarkdown = readOutput("docs/deployment.md");
    for (const command of ["tenson_compose pull api admin", "tenson_compose build api admin"]) {
      expect(deployment).toContain(command);
      expect(deploymentMarkdown).toContain(command);
    }
    expect(deploymentMarkdown).not.toMatch(/<\/?Tabs?\b/);

    const overview = readOutput("docs.md");
    expect(overview).toContain("### 快速上手");
    expect(overview).toContain(
      `[快速开始](${siteUrl}${withBasePath("/docs/getting-started", configuredBasePath)})`,
    );
    expect(overview).toContain("docker-compose.prod.yml");
    expect(overview).not.toMatch(/<\/?(?:Cards?|Files?|Folder|ImageZoom)\b/);
  });

  it("resolves every root-relative asset and navigation URL against the configured base path", () => {
    const pages = i18n.languages.flatMap((locale) => [
      prefix(locale),
      `${prefix(locale)}/api-reference`,
      ...docUrls(locale),
    ]);
    for (const page of pages) {
      const htmlFile = page + "/index.html";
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

    if (!configuredBasePath) return;
    const jsFiles = readdirSync(path.join(PUBLIC_OUTPUT_DIR, "assets")).filter((file) =>
      file.endsWith(".js"),
    );
    const staticFnChunk = jsFiles
      .map((file) => readOutput(path.join("assets", file)))
      .find((content) => content.includes("/__tsr/staticServerFnCache/"));
    expect(staticFnChunk).toBeDefined();
    const assetsBundle = jsFiles.map((file) => readOutput(path.join("assets", file))).join("\n");
    expect(assetsBundle).toContain(configuredBasePath);
  });

  it("prerenders static /404.html, /sitemap.xml, canonical, Open Graph, and absolute hrefLang metadata", () => {
    const notFoundHtml = readOutput("404.html");
    expect(notFoundHtml).toContain("404");
    expect(notFoundHtml).toContain("noindex, follow");

    const sitemapXml = readOutput("sitemap.xml");
    expect(sitemapXml).toContain("<urlset");
    expect(sitemapXml).toContain("<loc>https://");
    expect(sitemapXml).toContain('hreflang="x-default"');
    expect(sitemapXml).toContain("/docs/guides/downstream-customization");

    const homeHtml = readOutput("index.html");
    expect(homeHtml).toContain('rel="canonical" href="https://');
    expect(homeHtml).toContain('property="og:title"');
    expect(homeHtml).toContain('property="og:url" content="https://');
    expect(homeHtml).toContain('rel="alternate" hrefLang="x-default" href="https://');
  });
});
