import { canonicalUrl, type Locale, withBasePath } from "@/i18n/config";
import { messages } from "@/i18n/messages";

import { absoluteUrl, appName, appVersion, docsRoute, repositoryUrl } from "./shared";
import type { DocNavigation } from "./source";

const root = absoluteUrl(withBasePath("/"));
const organization = { "@id": root + "#organization" };
const software = { "@id": root + "#software" };

export function homeGraph(locale: Locale) {
  const home = canonicalUrl(locale, "");
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        ...organization,
        name: appName,
        url: root,
        logo: absoluteUrl(withBasePath("/apple-touch-icon.png")),
        sameAs: [repositoryUrl],
      },
      {
        "@type": "WebSite",
        "@id": home + "#website",
        name: appName,
        url: home,
        inLanguage: locale,
        publisher: organization,
        about: software,
      },
      {
        "@type": "SoftwareApplication",
        ...software,
        name: appName,
        description: messages[locale].description,
        url: root,
        publisher: organization,
        applicationCategory: "DeveloperApplication",
        operatingSystem: "Cross-platform",
        license: "https://opensource.org/license/mit",
        codeRepository: repositoryUrl,
        softwareVersion: appVersion,
        offers: { "@type": "Offer", price: 0, priceCurrency: "USD" },
      },
    ],
  };
}

export function articleGraph(page: {
  locale: Locale;
  url: string;
  title: string;
  description: string;
  lastModified?: string;
  navigation: DocNavigation;
}) {
  const home = canonicalUrl(page.locale, "");
  const url = absoluteUrl(withBasePath(page.url));
  const labels = messages[page.locale];
  const trail = [
    { name: labels.home, item: home },
    { name: labels.docs, item: canonicalUrl(page.locale, docsRoute) },
    { name: page.navigation.group, item: absoluteUrl(withBasePath(page.navigation.groupUrl)) },
    { name: page.title, item: url },
  ];
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "TechArticle",
        "@id": url + "#article",
        headline: page.title,
        description: page.description,
        url,
        inLanguage: page.locale,
        author: organization,
        publisher: organization,
        isPartOf: { "@id": home + "#website" },
        ...(page.lastModified && { dateModified: page.lastModified }),
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: trail.map((entry, index) => ({
          "@type": "ListItem",
          position: index + 1,
          ...entry,
        })),
      },
    ],
  };
}

export function apiReferenceGraph(locale: Locale) {
  const home = canonicalUrl(locale, "");
  const url = canonicalUrl(locale, "/api-reference");
  const labels = messages[locale];
  const trail = [
    { name: labels.home, item: home },
    { name: labels.api, item: url },
  ];
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": url + "#webpage",
        name: `${labels.api} — ${appName}`,
        description: labels.apiRefDescription,
        url,
        inLanguage: locale,
        publisher: organization,
        isPartOf: { "@id": home + "#website" },
        about: software,
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: trail.map((entry, index) => ({
          "@type": "ListItem",
          position: index + 1,
          ...entry,
        })),
      },
    ],
  };
}
