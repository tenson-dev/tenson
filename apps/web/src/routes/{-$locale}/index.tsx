import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useFumadocsLoader } from "fumadocs-core/source/client";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Scale,
  Fingerprint,
  FileSpreadsheet,
  History,
  CalendarClock,
} from "lucide-react";

import { AccessDiagram } from "@/components/access-diagram";
import { AgentExamples } from "@/components/agent-examples";
import { DataScope } from "@/components/data-scope";
import { DocsDirectory } from "@/components/docs-directory";
import { CopyCommand, HomeTerminal } from "@/components/home-terminal";
import { ApiLink, Brand, ProjectLink } from "@/components/site-header";
import { TechStackShowcase } from "@/components/tech-stack-showcase";
import { alternates, canonicalLink, canonicalUrl, type Locale, openGraphMeta } from "@/i18n/config";
import { messages } from "@/i18n/messages";
import { routeLocale, useSite } from "@/i18n/site";
import { withBasePath } from "@/lib/base-path";
import { appName, adminUrl, repositoryUrl } from "@/lib/shared";
import { staticFunctionMiddleware } from "@/lib/static-fn-middleware";
import { homeGraph } from "@/lib/structured-data";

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
        { "script:ld+json": homeGraph(loaderData.locale) },
        ...openGraphMeta({
          title,
          description,
          locale: loaderData.locale,
          path: "",
          type: "website",
        }),
      ],
      links: [
        canonicalLink(loaderData.locale, ""),
        ...alternates(""),
        {
          rel: "alternate",
          type: "text/plain",
          title: "llms.txt",
          href: canonicalUrl(loaderData.locale, "/llms.txt"),
        },
      ],
    };
  },
  component: HomePage,
});

const capabilities = [
  ["identity", "identityNote", "platform/auth-and-sessions", Fingerprint],
  ["files", "filesNote", "platform/files-and-attachments", FileSpreadsheet],
  ["audit", "auditNote", "platform/security-and-audit", History],
  ["operations", "operationsNote", "platform/jobs-and-webhooks", CalendarClock],
] as const;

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
                  <code>~/tenson</code>
                  <span>
                    <Scale aria-hidden />
                    MIT License
                  </span>
                </div>
                <h1>
                  {t.headline}
                  <br />
                  {t.lead}
                  <em>{t.focus}</em>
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
                  <ProjectLink className="btn" />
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
        <AgentExamples />
        <DataScope />
        <ul className="wrapper admin-guides">
          {capabilities.map(([title, note, slug, Icon]) => (
            <li key={slug}>
              <Link to={base + "/docs/" + slug}>
                <Icon aria-hidden />
                <strong>
                  {t[title]}
                  <ArrowRight aria-hidden />
                </strong>
                <span>{t[note]}</span>
              </Link>
            </li>
          ))}
        </ul>
        <HomeTerminal />
        <DocsDirectory tree={pageTree} />
      </main>
      <footer className="site-footer">
        <div className="wrapper">
          <Brand />
          <div>
            <Link to={base + "/docs"}>{t.docs}</Link>
            <Link to={base + "/docs/getting-started"}>{t.start}</Link>
            <Link to={base + "/docs/deployment"}>{t.deployment}</Link>
            <ProjectLink />
            {adminUrl && (
              <a href={repositoryUrl} target="_blank" rel="noreferrer">
                GitHub
                <ArrowUpRight aria-hidden />
              </a>
            )}
            <ApiLink />
            <a href={withBasePath(base + "/llms.txt")}>llms.txt</a>
            <a href={withBasePath(base + "/llms-full.txt")}>llms-full.txt</a>
          </div>
        </div>
      </footer>
    </>
  );
}
