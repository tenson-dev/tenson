import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { staticFunctionMiddleware } from "@tanstack/start-static-server-functions";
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
import { ArrowLeft, ArrowRight, BookOpen, ChevronRight } from "lucide-react";
import { Suspense, use } from "react";

import { DocStatusBadge } from "@/components/doc-status-badge";
import { useMDXComponents } from "@/components/mdx";
import { docs, type DocStatus } from "@/lib/docs";
import { baseOptions } from "@/lib/layout.shared";
import { appName, zhCnTranslations } from "@/lib/shared";
import type { DocNavigation } from "@/lib/source";

export const Route = createFileRoute("/docs/$")({
  component: Page,
  loader: async ({ params }) => {
    const slugs = params._splat ? params._splat.split("/").filter(Boolean) : [];
    const data = await loader({ data: slugs });
    await docs.getPage(data.path)?.preload();
    return data;
  },
  head: ({ loaderData }) => ({
    meta: loaderData
      ? [
          {
            title: `${loaderData.title} — ${appName} 文档`,
          },
          ...(loaderData.description
            ? [
                {
                  name: "description",
                  content: loaderData.description,
                },
              ]
            : []),
        ]
      : [],
  }),
});

const loader = createServerFn({
  method: "GET",
})
  .validator((slugs: string[]) => slugs)
  .middleware([staticFunctionMiddleware])
  .handler(async ({ data: slugs }) => {
    // Keep Lucide's full sidebar icon registry in the server bundle.
    const { source, getDocNavigation } = await import("@/lib/source");
    const page = source.getPage(slugs);
    if (!page) throw notFound();

    return {
      path: page.path,
      title: page.data.title,
      description: page.data.description ?? "",
      status: page.data.status,
      navigation: getDocNavigation(page.url),
      markdownUrl: `${page.url}.md`,
      pageTree: await source.serializePageTree(source.getPageTree()),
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
        {previous ? "上一篇" : "下一篇"}
        {!previous && <Icon aria-hidden="true" />}
      </span>
      <span className="doc-pagination-title">{page.title}</span>
      {page.description && <span className="doc-pagination-description">{page.description}</span>}
    </Link>
  );
}

function DocPagination({ previous, next }: DocNavigation) {
  return (
    <nav className="doc-pagination" aria-label="文档翻页">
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
      tableOfContent={{ style: "clerk" }}
      tableOfContentPopover={{
        trigger: { "aria-label": zhCnTranslations["On this page(table of contents)"] },
      }}
      slots={{ footer: () => <DocPagination {...navigation} /> }}
    >
      <header className="doc-header">
        <div className="doc-context">
          <nav aria-label="文档分组" className="doc-breadcrumb">
            <BookOpen aria-hidden="true" />
            <Link to="/docs/$" params={{ _splat: "" }} activeOptions={{ exact: true }}>
              文档
            </Link>
            {navigation.group && (
              <>
                <ChevronRight aria-hidden="true" />
                <span>{navigation.group}</span>
              </>
            )}
          </nav>
          {status && <DocStatusBadge status={status} />}
        </div>
        <DocsTitle className="doc-title">{page.title}</DocsTitle>
        <DocsDescription className="doc-description">{page.description}</DocsDescription>
        <div className="doc-actions">
          <div className="doc-action-group">
            <MarkdownCopyButton markdownUrl={markdownUrl} />
            <ViewOptionsPopover markdownUrl={markdownUrl} />
          </div>
        </div>
      </header>
      <DocsBody className="doc-prose">
        <MDX components={mdxComponents} />
      </DocsBody>
    </DocsPage>
  );
}

function Page() {
  const { pageTree, path, markdownUrl, navigation, status } = useFumadocsLoader(
    Route.useLoaderData(),
  );

  return (
    <DocsLayout {...baseOptions()} tree={pageTree} containerProps={{ className: "doc-shell" }}>
      <Suspense fallback={<DocsLoadingSkeleton />}>
        <Content path={path} markdownUrl={markdownUrl} navigation={navigation} status={status} />
      </Suspense>
    </DocsLayout>
  );
}
