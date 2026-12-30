import { createFileRoute } from "@tanstack/react-router";

import { alternates, canonicalUrl, i18n, prefix } from "@/i18n/config";
import { getApiReferenceSlugs } from "@/lib/openapi";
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
  const relativePaths = [
    "",
    "/api-reference",
    ...getApiReferenceSlugs().map((slug) => `/api-reference/${slug}`),
    ...source.getPages(i18n.defaultLanguage).map((page) => page.url),
  ];

  const urls: string[] = [];
  for (const relativePath of relativePaths) {
    const alternateLinks = alternates(relativePath)
      .map(
        ({ hrefLang, href }) =>
          `    <xhtml:link rel="alternate" hreflang="${escapeXml(hrefLang)}" href="${escapeXml(href)}" />`,
      )
      .join("\n");

    for (const locale of i18n.languages) {
      const lastModified = source.getPageByUrl(prefix(locale) + relativePath)?.data.lastModified;
      const lastmod = lastModified ? `\n    <lastmod>${lastModified}</lastmod>` : "";
      urls.push(
        `  <url>\n    <loc>${escapeXml(canonicalUrl(locale, relativePath))}</loc>${lastmod}\n${alternateLinks}\n  </url>`,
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
