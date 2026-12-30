import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useFumadocsLoader } from "fumadocs-core/source/client";
import type { TOCItemType } from "fumadocs-core/toc";
import type { OpenAPIPageProps_Spec } from "fumadocs-openapi/ui";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/layouts/docs/page";
import { SidebarTrigger, useSidebar } from "fumadocs-ui/layouts/docs/slots/sidebar";
import { ArrowLeft, ArrowRight, BookOpen, ChevronRight, Download, PanelLeft } from "lucide-react";

import { OpenAPIPage } from "@/components/api-reference-viewer";
import { ProjectLink } from "@/components/site-header";
import { alternates, canonicalLink, type Locale, openGraphMeta } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import { assertFound, routeLocale, useSite } from "@/i18n/site";
import { withBasePath } from "@/lib/base-path";
import type { ApiModuleSummary } from "@/lib/openapi";
import { absoluteUrl, appName, appVersion } from "@/lib/shared";
import { staticFunctionMiddleware } from "@/lib/static-fn-middleware";
import { apiReferenceGraph } from "@/lib/structured-data";

export const Route = createFileRoute("/{-$locale}/api-reference/$")({
  component: ApiReferenceRoutePage,
  loader: async ({ params }) => {
    const slugs = params._splat ? params._splat.split("/").filter(Boolean) : [];
    return loader({ data: { slugs, locale: routeLocale(params.locale) } });
  },
  head: ({ loaderData }) => {
    if (!loaderData) {
      return { meta: [], links: alternates("/api-reference") };
    }
    const { locale, relativePath, title, description } = loaderData;
    const fullTitle = `${title} — ${appName}`;
    return {
      meta: [
        { title: fullTitle },
        { name: "description", content: description },
        ...(relativePath === "/api-reference"
          ? [{ "script:ld+json": apiReferenceGraph(locale) }]
          : []),
        ...openGraphMeta({
          title: fullTitle,
          description,
          locale,
          path: relativePath,
          type: "website",
        }),
      ],
      links: [
        canonicalLink(locale, relativePath),
        ...alternates(relativePath),
        {
          rel: "alternate",
          type: "application/openapi+json",
          title: `OpenAPI 3.1 (v${appVersion})`,
          href: absoluteUrl(withBasePath("/openapi.json")),
        },
      ],
    };
  },
});

const loader = createServerFn({
  method: "GET",
})
  .validator((input: { slugs: string[]; locale: Locale }) => input)
  .middleware([staticFunctionMiddleware])
  .handler(async ({ data: { slugs, locale } }) => {
    const { apiSource, getApiModules, getApiNavigation, getApiPageTree, stripInlineMarkdown } =
      await import("@/lib/openapi");
    const pageTree = await apiSource.serializePageTree(getApiPageTree(locale));

    if (slugs.length === 0) {
      const modules = getApiModules(locale);
      const totalOperations = modules.reduce((sum, item) => sum + item.operationCount, 0);
      return {
        kind: "overview" as const,
        locale,
        relativePath: "/api-reference",
        title: messages[locale].api,
        description: messages[locale].apiRefDescription,
        pageTree,
        modules,
        totalOperations,
        navigation: getApiNavigation(undefined, locale),
      };
    }

    const page = apiSource.getPage(slugs);
    assertFound(page);
    const slug = page.slugs[0] ?? "";
    const rawProps = page.data.getOpenAPIPageProps();
    const toc = page.data.toc.map((item) => ({
      title:
        typeof item.title === "string" || typeof item.title === "number" ? String(item.title) : "",
      url: item.url,
      depth: item.depth,
    }));

    return {
      kind: "tag" as const,
      locale,
      relativePath: `/api-reference/${slug}`,
      title: `${page.data.title} — ${messages[locale].api}`,
      heading: page.data.title,
      description: page.data.description
        ? stripInlineMarkdown(page.data.description)
        : messages[locale].apiRefDescription,
      pageTree,
      toc,
      openApiProps: {
        document: rawProps.document,
        operations: rawProps.operations,
        webhooks: rawProps.webhooks,
        showTitle: true,
        showDescription: true,
      },
      navigation: getApiNavigation(slug, locale),
    };
  });

function MobileApiNav() {
  const { t } = useSite();
  return (
    <SidebarTrigger className="doc-mobile-nav">
      <PanelLeft aria-hidden />
      {t.api}
    </SidebarTrigger>
  );
}

function ApiPagination({
  previous,
  next,
}: {
  previous?: { url: string; title: string; description?: string };
  next?: { url: string; title: string; description?: string };
}) {
  const { t } = useSite();
  return (
    <nav className="doc-pagination" aria-label={t.pagination}>
      {previous && (
        <Link
          to={previous.url}
          activeOptions={{ exact: true }}
          rel="prev"
          className="doc-pagination-link"
        >
          <span className="doc-pagination-direction">
            <ArrowLeft aria-hidden="true" />
            {t.previous}
          </span>
          <span className="doc-pagination-title">{previous.title}</span>
          {previous.description && (
            <span className="doc-pagination-description">{previous.description}</span>
          )}
        </Link>
      )}
      {next && (
        <Link
          to={next.url}
          activeOptions={{ exact: true }}
          rel="next"
          className="doc-pagination-link"
        >
          <span className="doc-pagination-direction">
            {t.next}
            <ArrowRight aria-hidden="true" />
          </span>
          <span className="doc-pagination-title">{next.title}</span>
          {next.description && (
            <span className="doc-pagination-description">{next.description}</span>
          )}
        </Link>
      )}
    </nav>
  );
}

function ApiOverviewContent({
  modules,
  totalOperations,
  navigation,
}: {
  modules: ApiModuleSummary[];
  totalOperations: number;
  navigation: {
    group: string;
    previous?: { url: string; title: string; description?: string };
    next?: { url: string; title: string; description?: string };
  };
}) {
  const { base, t, labels } = useSite();
  const { collapsed, setCollapsed } = useSidebar();
  const specUrl = withBasePath("/openapi.json");

  const grouped = new Map<string, ApiModuleSummary[]>();
  for (const mod of modules) {
    const list = grouped.get(mod.group) ?? [];
    list.push(mod);
    grouped.set(mod.group, list);
  }

  const toc: TOCItemType[] = Array.from(grouped.keys()).map((group) => ({
    title: group,
    url: `#group-${encodeURIComponent(group)}`,
    depth: 2,
  }));

  return (
    <DocsPage
      className="doc-article"
      toc={toc}
      breadcrumb={{ enabled: false }}
      tableOfContent={{
        style: "normal",
        footer: (
          <div className="doc-resources">
            <ProjectLink />
          </div>
        ),
      }}
      tableOfContentPopover={{
        trigger: { "aria-label": labels["On this page(table of contents)"] },
      }}
      slots={{ footer: () => <ApiPagination {...navigation} /> }}
    >
      <header className="doc-header">
        <div className="doc-context">
          <button
            type="button"
            className="doc-collapse"
            aria-label={
              collapsed
                ? labels["Show Sidebar(sidebar)"]
                : labels["Collapse Sidebar(sidebar)(aria-label)"]
            }
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
          >
            <PanelLeft aria-hidden />
          </button>
          <nav aria-label={t.group} className="doc-breadcrumb">
            <span>{t.api}</span>
          </nav>
          <span className="doc-status" data-status="new">
            OpenAPI 3.1 · v{appVersion} · {t.apiRefReadOnly} · {totalOperations} APIs
          </span>
        </div>
        <DocsTitle className="doc-title">{t.api}</DocsTitle>
        <DocsDescription className="doc-description">{t.apiRefDescription}</DocsDescription>
        <div className="api-overview-actions">
          <Link to={base + "/docs/guides/api-and-sdk"} className="api-overview-action">
            <BookOpen aria-hidden />
            {t.apiGuide}
          </Link>
          <a href={specUrl} download="tenson-openapi.json" className="api-overview-action">
            <Download aria-hidden />
            {t.apiRefDownload}
          </a>
        </div>
      </header>

      <DocsBody className="doc-prose">
        {Array.from(grouped.entries()).map(([groupName, items]) => (
          <section key={groupName}>
            <h2 id={`group-${encodeURIComponent(groupName)}`}>{groupName}</h2>
            <div className="api-overview-grid not-prose">
              {items.map((item) => (
                <Link key={item.slug} to={item.url} className="api-overview-card">
                  <div className="api-overview-card-head">
                    <span className="api-overview-card-title">{item.title}</span>
                    <span className="api-overview-card-count">{item.operationCount}</span>
                  </div>
                  {item.description && <p className="api-overview-card-desc">{item.description}</p>}
                </Link>
              ))}
            </div>
          </section>
        ))}
      </DocsBody>
    </DocsPage>
  );
}

function ApiTagContent({
  heading,
  description,
  toc,
  openApiProps,
  navigation,
}: {
  heading: string;
  description: string;
  toc: TOCItemType[];
  openApiProps: Omit<OpenAPIPageProps_Spec, "payload">;
  navigation: {
    group: string;
    previous?: { url: string; title: string; description?: string };
    next?: { url: string; title: string; description?: string };
  };
}) {
  const { base, t, labels } = useSite();
  const { collapsed, setCollapsed } = useSidebar();
  const specUrl = withBasePath("/openapi.json");

  return (
    <DocsPage
      className="doc-article"
      toc={toc}
      breadcrumb={{ enabled: false }}
      tableOfContent={{
        style: "normal",
        footer: (
          <div className="doc-resources">
            <ProjectLink />
            <a href={specUrl} download="tenson-openapi.json">
              <Download aria-hidden />
              {t.apiRefDownload}
            </a>
          </div>
        ),
      }}
      tableOfContentPopover={{
        trigger: { "aria-label": labels["On this page(table of contents)"] },
      }}
      slots={{ footer: () => <ApiPagination {...navigation} /> }}
    >
      <header className="doc-header">
        <div className="doc-context">
          <button
            type="button"
            className="doc-collapse"
            aria-label={
              collapsed
                ? labels["Show Sidebar(sidebar)"]
                : labels["Collapse Sidebar(sidebar)(aria-label)"]
            }
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
          >
            <PanelLeft aria-hidden />
          </button>
          <nav aria-label={t.group} className="doc-breadcrumb">
            <Link to={base + "/api-reference"} activeOptions={{ exact: true }}>
              {t.api}
            </Link>
            <ChevronRight aria-hidden />
            <span>{navigation.group}</span>
          </nav>
          <span className="doc-status" data-status="new">
            {openApiProps.operations?.length ?? 0} APIs
          </span>
        </div>
        <DocsTitle className="doc-title">{heading}</DocsTitle>
        <DocsDescription className="doc-description">{description}</DocsDescription>
      </header>
      <DocsBody className="doc-prose">
        <OpenAPIPage {...openApiProps} payload={{}} />
      </DocsBody>
    </DocsPage>
  );
}

function ApiReferenceRoutePage() {
  const data = useFumadocsLoader(Route.useLoaderData());

  return (
    <DocsLayout
      slots={{ header: MobileApiNav, navTitle: () => null, languageSelect: false }}
      themeSwitch={{ enabled: false }}
      searchToggle={{ enabled: false }}
      sidebar={{
        collapsible: true,
        components: { Separator: ({ item }) => <p className="doc-category">{item.name}</p> },
      }}
      tree={data.pageTree}
      containerProps={{ className: "doc-shell" }}
    >
      {data.kind === "overview" ? (
        <ApiOverviewContent
          modules={data.modules}
          totalOperations={data.totalOperations}
          navigation={data.navigation}
        />
      ) : (
        <ApiTagContent
          heading={data.heading}
          description={data.description}
          toc={data.toc}
          openApiProps={data.openApiProps}
          navigation={data.navigation}
        />
      )}
    </DocsLayout>
  );
}
