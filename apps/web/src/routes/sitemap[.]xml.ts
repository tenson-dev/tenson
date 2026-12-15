import { createFileRoute } from "@tanstack/react-router";

import { canonicalUrl, i18n, prefix } from "@/i18n/config";
import { source } from "@/lib/source";

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function buildSitemapXml(): string {
  const relativePaths = new Set<string>([""]);
  for (const page of source.getPages(i18n.defaultLanguage)) {
    const relative = page.url.slice(prefix(i18n.defaultLanguage).length);
    relativePaths.add(relative);
  }

  const urls: string[] = [];
  for (const relativePath of relativePaths) {
    const alternateLinks = [
      ...i18n.languages.map(
        (locale) =>
          `    <xhtml:link rel="alternate" hreflang="${escapeXml(locale)}" href="${escapeXml(canonicalUrl(locale, relativePath))}" />`,
      ),
      `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(canonicalUrl(i18n.defaultLanguage, relativePath))}" />`,
    ].join("\n");

    for (const locale of i18n.languages) {
      urls.push(
        `  <url>\n    <loc>${escapeXml(canonicalUrl(locale, relativePath))}</loc>\n${alternateLinks}\n  </url>`,
      );
    }
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

export const Route = createFileRoute("/sitemap.xml")({
  server: {
    handlers: {
      GET: () =>
        new Response(buildSitemapXml(), {
          headers: {
            "content-type": "application/xml; charset=utf-8",
          },
        }),
    },
  },
});
