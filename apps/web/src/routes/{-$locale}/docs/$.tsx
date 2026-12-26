import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useFumadocsLoader } from "fumadocs-core/source/client";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
  ViewOptionsPopover,
} from "fumadocs-ui/layouts/docs/page";
import { SidebarTrigger, useSidebar } from "fumadocs-ui/layouts/docs/slots/sidebar";
import { ArrowLeft, ArrowRight, PanelLeft, ChevronRight } from "lucide-react";
import { Suspense, use } from "react";

import { DocStatusBadge } from "@/components/doc-status-badge";
import { useMDXComponents } from "@/components/mdx";
import { ApiLink, ProjectLink } from "@/components/site-header";
import { alternates, canonicalLink, type Locale, openGraphMeta, prefix } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import { routeLocale, useSite } from "@/i18n/site";
import { withBasePath } from "@/lib/base-path";
import { docGroups } from "@/lib/doc-groups";
import { docs, type DocStatus } from "@/lib/docs";
import { absoluteUrl, appName } from "@/lib/shared";
import type { DocNavigation } from "@/lib/source";
import { staticFunctionMiddleware } from "@/lib/static-fn-middleware";
import { articleGraph } from "@/lib/structured-data";

export const Route = createFileRoute("/{-$locale}/docs/$")({
  component: Page,
  loader: async ({ params }) => {
    const slugs = params._splat ? params._splat.split("/").filter(Boolean) : [];
    const data = await loader({ data: { slugs, locale: routeLocale(params.locale) } });
    await docs.getPage(data.path)?.preload();
    return data;
  },
  head: ({ loaderData }) => {
    if (!loaderData) return { links: [], meta: [] };
    const relativePath = loaderData.url.slice(prefix(loaderData.locale).length);
    const title = `${loaderData.title} — ${appName} ${messages[loaderData.locale].docs}`;
    return {
      links: [
        canonicalLink(loaderData.locale, relativePath),
        ...alternates(relativePath),
        { rel: "alternate", type: "text/markdown", href: absoluteUrl(loaderData.markdownUrl) },
      ],
      meta: [
        { title },
        { "script:ld+json": articleGraph(loaderData) },
        ...(loaderData.description
          ? [
              {
                name: "description",
                content: loaderData.description,
              },
            ]
          : []),
        ...openGraphMeta({
          title,
          description: loaderData.description || undefined,
          locale: loaderData.locale,
          path: relativePath,
          type: "article",
        }),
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
    // Keep Lucide's full sidebar icon registry in the server bundle.
    const { source, getDocNavigation } = await import("@/lib/source");
    const page = source.getPage(slugs, locale);
    if (!page) throw notFound();

    return {
      locale,
      url: page.url,
      path: page.path,
      title: page.data.title,
      lastModified: page.data.lastModified,
      description: page.data.description ?? "",
      status: page.data.status,
      navigation: getDocNavigation(page.url, locale),
      markdownUrl: withBasePath(`${page.url}.md`),
      pageTree: await source.serializePageTree(source.getPageTree(locale)),
    };
  });

function DocsLoadingSkeleton() {
  return (
    <DocsPage
      className="doc-article motion-safe:animate-pulse"
      aria-busy="true"
      breadcrumb={{ enabled: false }}
      footer={{ enabled: false }}
    >
      <div aria-hidden="true">
        <div className="bg-fd-muted mb-4 h-5 w-32 rounded-sm" />
        <div className="bg-fd-muted mb-3 h-9 w-3/5 rounded-sm" />
        <div className="bg-fd-muted h-5 w-4/5 max-w-[46rem] rounded-sm" />
        <div className="doc-actions">
          <div className="bg-fd-muted h-8 w-44 rounded-md" />
        </div>
      </div>
      <div className="grid max-w-[46rem] gap-3" aria-hidden="true">
        <div className="bg-fd-muted h-4 rounded-sm" />
        <div className="bg-fd-muted h-4 w-11/12 rounded-sm" />
        <div className="bg-fd-muted h-4 w-2/3 rounded-sm" />
      </div>
    </DocsPage>
  );
}

function DocPageLink({
  page,
  direction,
}: {
  page: NonNullable<DocNavigation["next"]>;
  direction: "previous" | "next";
}) {
  const { t } = useSite();
  const previous = direction === "previous";
  const Icon = previous ? ArrowLeft : ArrowRight;

  return (
    <Link
      to={page.url}
      activeOptions={{ exact: true }}
      rel={previous ? "prev" : "next"}
      className="doc-pagination-link"
    >
      <span className="doc-pagination-direction">
        {previous && <Icon aria-hidden="true" />}
        {t[direction]}
        {!previous && <Icon aria-hidden="true" />}
      </span>
      <span className="doc-pagination-title">{page.title}</span>
      {page.description && <span className="doc-pagination-description">{page.description}</span>}
    </Link>
  );
}

function DocPagination({ previous, next }: DocNavigation) {
  const { t } = useSite();
  return (
    <nav className="doc-pagination" aria-label={t.pagination}>
      {previous && <DocPageLink page={previous} direction="previous" />}
      {next && <DocPageLink page={next} direction="next" />}
    </nav>
  );
}

function Content({
  path,
  markdownUrl,
  navigation,
  status,
}: {
  path: string;
  markdownUrl: string;
  navigation: DocNavigation;
  status?: DocStatus;
}) {
  const { base, t, labels } = useSite();
  const { collapsed, setCollapsed } = useSidebar();
  const page = docs.getPage(path);
  if (!page) throw new Error(`unknown page: ${path}`);

  const { toc } = use(page.load());
  const MDX = page.body;
  const mdxComponents = useMDXComponents();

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
            <ApiLink />
          </div>
        ),
      }}
      tableOfContentPopover={{
        trigger: { "aria-label": labels["On this page(table of contents)"] },
      }}
      slots={{ footer: () => <DocPagination {...navigation} /> }}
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
            <Link to={base + "/docs"} activeOptions={{ exact: true }}>
              {t.docs}
            </Link>
            {navigation.group && (
              <>
                <ChevronRight aria-hidden />
                <span>{navigation.group}</span>
              </>
            )}
          </nav>
          {status && <DocStatusBadge status={status} />}
          <div className="doc-action-group">
            <MarkdownCopyButton markdownUrl={markdownUrl} />
            <ViewOptionsPopover markdownUrl={markdownUrl} />
          </div>
        </div>
        <DocsTitle className="doc-title">{page.title}</DocsTitle>
        <DocsDescription className="doc-description">{page.description}</DocsDescription>
      </header>
      <DocsBody className="doc-prose">
        <MDX components={mdxComponents} />
      </DocsBody>
    </DocsPage>
  );
}

function MobileDocsNav() {
  const { t } = useSite();
  return (
    <SidebarTrigger className="doc-mobile-nav">
      <PanelLeft aria-hidden />
      {t.docNav}
    </SidebarTrigger>
  );
}

function Page() {
  const { pageTree, path, markdownUrl, navigation, status } = useFumadocsLoader(
    Route.useLoaderData(),
  );

  return (
    <DocsLayout
      slots={{ header: MobileDocsNav, navTitle: () => null, languageSelect: false }}
      themeSwitch={{ enabled: false }}
      searchToggle={{ enabled: false }}
      sidebar={{
        collapsible: true,
        components: { Separator: ({ item }) => <p className="doc-category">{item.name}</p> },
      }}
      tree={{
        ...pageTree,
        // 侧栏将目录标题和入口页分开显示，让两类分组都保留完整的文章标题。
        children: docGroups(pageTree).flatMap(({ name, pages }) => [
          { type: "separator" as const, name },
          ...pages,
        ]),
      }}
      containerProps={{ className: "doc-shell" }}
    >
      <Suspense fallback={<DocsLoadingSkeleton />}>
        <Content path={path} markdownUrl={markdownUrl} navigation={navigation} status={status} />
      </Suspense>
    </DocsLayout>
  );
}
