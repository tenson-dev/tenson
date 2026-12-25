import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

import { i18n, normalizeBasePath, prefix } from "@/i18n/config";
import { messages } from "@/i18n/messages";

import { docUrls, useDocsSource, WEB_ROOT } from "../support/docs";

const origin = (process.env.VITE_SITE_URL || "https://tenson.dev").replace(/\/+$/, "");
const basePath = normalizeBasePath(process.env.VITE_BASE_PATH);
const site = origin + basePath;

function readOutput(file: string) {
  return readFileSync(path.join(WEB_ROOT, ".output/public", file), "utf8");
}

const getSource = useDocsSource();

it("points every HTML and sitemap x-default to its English canonical while serving Chinese at /", () => {
  expect(readOutput("index.html")).toContain('lang="zh-CN"');
  const entries = Array.from(
    readOutput("sitemap.xml").matchAll(/<url>([\s\S]*?)<\/url>/g),
    ([, xml]) => xml!,
  );
  const paths = ["", ...docUrls("zh-CN")];
  expect(entries).toHaveLength(paths.length * i18n.languages.length);

  for (const relative of paths) {
    const english = `${site}/en-US${relative}`;
    for (const locale of i18n.languages) {
      const page = prefix(locale) + relative;
      const url = site + (page || "/");
      const html = readOutput(page + "/index.html");
      expect(html.includes(`rel="canonical" href="${url}"`), url).toBe(true);
      expect(html.includes(`hrefLang="x-default" href="${english}"`), url).toBe(true);
      const entry = entries.find((xml) => xml.includes(`<loc>${url}</loc>`));
      expect(entry, url).toContain(`hreflang="x-default" href="${english}"`);
    }
  }
});

it("allows all crawlers except on internal endpoints and advertises the canonical sitemap", () => {
  expect(readOutput("robots.txt").trim().split(/\r?\n/).filter(Boolean)).toEqual([
    "User-agent: *",
    "Allow: /",
    `Disallow: ${basePath}/api/search`,
    `Disallow: ${basePath}/__tsr/`,
    `Sitemap: ${site}/sitemap.xml`,
  ]);
});

it("publishes only available document modification dates in the sitemap", () => {
  const sitemap = readOutput("sitemap.xml");
  const fullHistory =
    spawnSync("git", ["rev-parse", "--is-shallow-repository"], {
      encoding: "utf8",
    }).stdout?.trim() === "false";
  let dateCount = 0;
  for (const page of getSource().source.getPages()) {
    const date = page.data.lastModified;
    if (!date) continue;
    expect(Number.isFinite(Date.parse(date)), page.url).toBe(true);
    expect(
      sitemap.includes(`<loc>${site}${page.url}</loc>\n    <lastmod>${date}</lastmod>`),
      page.url,
    ).toBe(true);
    dateCount++;
  }
  if (fullHistory) expect(dateCount).toBeGreaterThan(0);
  expect(sitemap.match(/<lastmod>/g) ?? []).toHaveLength(dateCount);
});

it("ships localized social images and base-path-aware browser and mobile icons", () => {
  const asset = (file: string) => readFileSync(path.join(WEB_ROOT, ".output/public", file));
  expect([...asset("favicon.ico").subarray(0, 4)]).toEqual([0, 0, 1, 0]);
  const touchIcon = asset("apple-touch-icon.png");
  expect([touchIcon.readUInt32BE(16), touchIcon.readUInt32BE(20)]).toEqual([180, 180]);
  expect(JSON.parse(readOutput("site.webmanifest"))).toMatchObject({
    name: "Tenson",
    icons: expect.arrayContaining([expect.objectContaining({ src: "./apple-touch-icon.png" })]),
  });
  for (const locale of i18n.languages) {
    const image = asset(`og/${locale}.png`);
    expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([1200, 630]);
    const head = readOutput(prefix(locale) + "/index.html").split("</head>")[0]!;
    for (const [rel, file] of [
      ["icon", "favicon.svg"],
      ["icon", "favicon.ico"],
      ["apple-touch-icon", "apple-touch-icon.png"],
      ["manifest", "site.webmanifest"],
    ]) {
      expect(head).toMatch(new RegExp(`<link rel="${rel}"[^>]*href="${basePath}/${file}"`));
    }
  }
});

it.each(i18n.languages)(
  "publishes localized Open Graph and Twitter Cards on every %s page",
  (locale) => {
    const image = `${site}/og/${locale}.png`;
    const alternates = i18n.languages
      .filter((alternateLocale) => alternateLocale !== locale)
      .map((alternateLocale) => alternateLocale.replace("-", "_"));
    for (const page of [prefix(locale), ...docUrls(locale)]) {
      const head = readOutput(page + "/index.html").split("</head>")[0]!;
      const meta = Object.fromEntries(
        Array.from(
          head.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]+)"/g),
          ([, key, content]) => [key, content],
        ),
      );
      const title = head.match(/<title>([^<]+)<\/title>/)?.[1];
      expect(meta, page).toMatchObject({
        "og:url": site + (page || "/"),
        "og:locale": locale.replace("-", "_"),
        "og:image": image,
        "og:image:width": "1200",
        "og:image:height": "630",
        "og:image:alt": `Tenson — ${messages[locale].title}`,
        "twitter:card": "summary_large_image",
        "twitter:title": title,
        "twitter:description": meta.description,
        "twitter:image": image,
      });
      expect(
        Array.from(
          head.matchAll(/property="og:locale:alternate" content="([^"]+)"/g),
          ([, alternateLocale]) => alternateLocale,
        ),
        page,
      ).toEqual(alternates);
    }
  },
);

function readGraph(page: string) {
  const head = readOutput(page + "/index.html").split("</head>")[0]!;
  const scripts = Array.from(
    head.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g),
  );
  expect(scripts, page).toHaveLength(1);
  const payload = JSON.parse(scripts[0]![1]!) as {
    "@context": string;
    "@graph": Record<string, unknown>[];
  };
  expect(payload["@context"]).toBe("https://schema.org");
  return Object.fromEntries(payload["@graph"].map((node) => [node["@type"], node]));
}

it.each(i18n.languages)(
  "links the project, website and released software on the %s homepage",
  (locale) => {
    const graph = readGraph(prefix(locale));
    const home = site + (prefix(locale) || "/");
    const publisher = { "@id": site + "/#organization" };
    const repository = "https://github.com/tenson-dev/tenson";
    const { version } = JSON.parse(
      readFileSync(path.join(WEB_ROOT, "../../package.json"), "utf8"),
    ) as { version: string };
    expect(graph.Organization).toEqual({
      "@type": "Organization",
      ...publisher,
      name: "Tenson",
      url: site + "/",
      logo: site + "/apple-touch-icon.png",
      sameAs: [repository],
    });
    expect(graph.WebSite).toMatchObject({
      "@id": home + "#website",
      url: home,
      inLanguage: locale,
      publisher,
    });
    expect(graph.SoftwareApplication).toMatchObject({
      "@id": site + "/#software",
      name: "Tenson",
      publisher,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Cross-platform",
      license: "https://opensource.org/license/mit",
      codeRepository: repository,
      softwareVersion: version,
      offers: { "@type": "Offer", price: 0, priceCurrency: "USD" },
    });
  },
);

it.each(i18n.languages)(
  "publishes the article, modification date and breadcrumb trail for every %s document",
  (locale) => {
    const home = site + (prefix(locale) || "/");
    const docs = site + prefix(locale) + "/docs";
    const publisher = { "@id": site + "/#organization" };
    const labels = messages[locale];
    const { source } = getSource();
    let group;
    let firstPage;
    for (const node of source.getPageTree(locale).children) {
      if (node.type === "separator") {
        group = node.name;
        firstPage = undefined;
        continue;
      }
      if (node.type !== "page") continue;
      firstPage ??= site + node.url;
      const { data } = source.getPageByUrl(node.url)!;
      const { TechArticle, BreadcrumbList } = readGraph(node.url);
      expect(TechArticle, node.url).toMatchObject({
        headline: data.title,
        description: data.description,
        url: site + node.url,
        inLanguage: locale,
        author: publisher,
        publisher,
        isPartOf: { "@id": home + "#website" },
      });
      expect(TechArticle?.dateModified, node.url).toBe(data.lastModified);
      expect(BreadcrumbList?.itemListElement, node.url).toEqual([
        { "@type": "ListItem", position: 1, name: labels.home, item: home },
        { "@type": "ListItem", position: 2, name: labels.docs, item: docs },
        { "@type": "ListItem", position: 3, name: group, item: firstPage },
        { "@type": "ListItem", position: 4, name: data.title, item: site + node.url },
      ]);
    }
  },
);

it("keeps social metadata off the unlocalized 404 page", () => {
  const head = readOutput("404.html").split("</head>")[0]!;
  expect(head.match(/<meta property="og:[^"]+"/g)).toBeNull();
});
