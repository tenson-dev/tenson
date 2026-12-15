import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useFumadocsLoader } from "fumadocs-core/source/client";
import { ArrowDown, ArrowRight, ArrowUpRight, GitBranch } from "lucide-react";

import { AccessDiagram } from "@/components/access-diagram";
import { DataScope } from "@/components/data-scope";
import { DocsDirectory } from "@/components/docs-directory";
import { CopyCommand, HomeTerminal } from "@/components/home-terminal";
import { Brand } from "@/components/site-header";
import { TechStackShowcase } from "@/components/tech-stack-showcase";
import { alternates, canonicalLink, type Locale, openGraphMeta } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import { routeLocale, useSite } from "@/i18n/site";
import { withBasePath } from "@/lib/base-path";
import { appName, localAdminUrl, localApiReferenceUrl } from "@/lib/shared";
import { staticFunctionMiddleware } from "@/lib/static-fn-middleware";

const directory = createServerFn({ method: "GET" })
  .validator((locale: Locale) => locale)
  .middleware([staticFunctionMiddleware])
  .handler(async ({ data: locale }) => {
    const { source } = await import("@/lib/source");
    return { locale, pageTree: await source.serializePageTree(source.getPageTree(locale)) };
  });

export const Route = createFileRoute("/{-$locale}/")({
  loader: ({ params }) => directory({ data: routeLocale(params.locale) }),
  head: ({ loaderData }) => {
    if (!loaderData) {
      return { meta: [], links: alternates("") };
    }
    const title = appName + " — " + messages[loaderData.locale].title;
    const description = messages[loaderData.locale].description;
    return {
      meta: [
        { title },
        { name: "description", content: description },
        ...openGraphMeta({
          title,
          description,
          locale: loaderData.locale,
          path: "",
          type: "website",
        }),
      ],
      links: [canonicalLink(loaderData.locale, ""), ...alternates("")],
    };
  },
  component: HomePage,
});

function HomePage() {
  const { base, t, labels } = useSite();
  const { pageTree } = useFumadocsLoader(Route.useLoaderData());
  return (
    <>
      <a className="skip" href="#main">
        {labels["Skip to Content(skip link)"]}
      </a>
      <main id="main" className="landing">
        <section className="hero">
          <div className="outer">
            <i className="reg top-left" />
            <i className="reg top-right" />
            <i className="reg bottom-left" />
            <i className="reg bottom-right" />
            <div className="wrapper hero-block">
              <div className="intro">
                <div className="pwd">
                  <strong>❯</strong>
                  <code>~/tanstack-admin</code>
                  <span>
                    <GitBranch aria-hidden />
                    develop
                  </span>
                </div>
                <h1>
                  {t.headline}
                  <br />
                  {t.lead}
                  <em>{t.focus}</em>
                  {t.end}
                  <span className="cursor" aria-hidden />
                </h1>
                <p>
                  {t.intro}
                  <br />
                  <span className="full-intro">{t.detail}</span>
                  <span className="short-intro">{t.compact}</span>
                </p>
                <div className="hero-actions">
                  <Link to={base + "/docs/getting-started"} className="btn primary">
                    {t.start}
                    <ArrowRight aria-hidden />
                  </Link>
                  <a href={localAdminUrl} target="_blank" rel="noreferrer" className="btn">
                    {t.admin}
                    <ArrowUpRight aria-hidden />
                  </a>
                </div>
                <div className="cli-line">
                  <CopyCommand text="pnpm dev">
                    <span aria-hidden>$</span>
                    <code>pnpm dev</code>
                  </CopyCommand>
                  <a href="#local" className="local-guide">
                    {t.firstRun}
                    <ArrowDown aria-hidden />
                  </a>
                </div>
              </div>
              <AccessDiagram />
            </div>
          </div>
        </section>
        <TechStackShowcase />
        <DataScope />
        <HomeTerminal />
        <DocsDirectory tree={pageTree} />
      </main>
      <footer className="site-footer">
        <div className="wrapper">
          <Brand />
          <div>
            <Link to={base + "/docs"}>{t.docs}</Link>
            <Link to={base + "/docs/getting-started"}>{t.start}</Link>
            <a href={localAdminUrl} target="_blank" rel="noreferrer">
              {t.admin}
              <ArrowUpRight aria-hidden />
            </a>
            <a href={localApiReferenceUrl} target="_blank" rel="noreferrer">
              {t.api}
              <ArrowUpRight aria-hidden />
            </a>
            <a href={withBasePath(base + "/llms.txt")}>llms.txt</a>
            <a href={withBasePath(base + "/llms-full.txt")}>llms-full.txt</a>
          </div>
        </div>
      </footer>
    </>
  );
}
