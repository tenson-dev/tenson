import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

import { i18n, normalizeBasePath, prefix } from "@/i18n/config";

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
