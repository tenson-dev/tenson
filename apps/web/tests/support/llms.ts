import { expect } from "vitest";

import { i18n, type Locale, prefix, withBasePath } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import { extractMarkdownLinks } from "@/lib/markdown-links";
import { repositoryUrl, siteUrl } from "@/lib/shared";
import type { source } from "@/lib/source";

import { docUrls, expectedGroups } from "./docs";

const headingId = /^#{1,6} .+ \[#.+\]$/mu;

export function expectLlmsIndex(locale: Locale, index: string, full: string) {
  expect(index).toMatch(/^# Tenson\n\n> .+/u);
  expect(index).toContain(messages[locale === "zh-CN" ? "en-US" : locale].description);
  expect(index.match(/^## .+/gmu)).toEqual([
    "## " + messages[locale].docs,
    ...expectedGroups(locale).map((group) => "## " + group.name),
  ]);
  const links = extractMarkdownLinks(index);
  expect(links).toContain(repositoryUrl);
  for (const target of i18n.languages) {
    for (const file of ["llms.txt", "llms-full.txt"]) {
      expect(links).toContain(siteUrl + withBasePath(prefix(target) + "/" + file));
    }
  }
  expect(links.filter((link) => link.endsWith(".md"))).toEqual(
    docUrls(locale).map((url) => siteUrl + withBasePath(url + ".md")),
  );
  expect(full).not.toMatch(headingId);
}

export function expectPageMarkdown(
  page: ReturnType<typeof source.getPages>[number],
  markdown: string,
  full: string,
) {
  const heading = `# ${page.data.title} (${siteUrl}${withBasePath(page.url)})`;
  expect(markdown.split("\n")[0]).toBe(heading);
  expect(full).toContain(heading);
  expect(markdown, page.url).not.toMatch(headingId);
}
