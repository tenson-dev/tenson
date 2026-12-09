import { createFileRoute, Link } from "@tanstack/react-router";
import { HomeLayout } from "fumadocs-ui/layouts/home";
import {
  ArrowRight,
  BookOpen,
  ExternalLink,
  FileCode2,
  KeyRound,
  Lock,
  Network,
  Server,
  Shield,
  ShieldCheck,
  Terminal,
} from "lucide-react";

import { DocsDirectory } from "@/components/docs-directory";
import { HomeTerminal } from "@/components/home-terminal";
import { InteractiveTopology } from "@/components/interactive-topology";
import { updateSpotlightCoords } from "@/components/spotlight-card";
import { TechStackShowcase } from "@/components/tech-stack-showcase";
import { homeOptions } from "@/lib/layout.shared";
import { appName, localAdminUrl, localApiReferenceUrl } from "@/lib/shared";

export const Route = createFileRoute("/")({
  component: HomePage,
});

const DOCS_ROOT_PARAMS = { _splat: "" } as const;
const GETTING_STARTED_PARAMS = { _splat: "getting-started" } as const;
const ARCHITECTURE_PARAMS = { _splat: "architecture" } as const;

const HERO_TELEMETRY = [
  { code: "DOCS", value: "18", label: "架构与实践文档" },
  { code: "ADRS", value: "07", label: "正式架构决策" },
  { code: "SCOPE", value: "L1-L5", label: "行级数据隔离" },
  { code: "EDGE", value: "0ms DB", label: "文档零后端耦合" },
] as const;

const CAPABILITIES = [
  {
    index: "01",
    icon: Server,
    badge: "ADR-0001 / 0002",
    title: "独立 Hono API 与 OpenAPI 3.1 契约",
    description:
      "业务后端独立部署于 apps/api，基于 @hono/zod-openapi 导出静态契约并生成扁平强类型 SDK，同时提供 Scalar /reference 交互文档。",
    params: { _splat: "api-and-conventions" },
  },
  {
    index: "02",
    icon: KeyRound,
    badge: "ADR-0003",
    title: "Better Auth 双平面与零窗口吊销",
    description:
      "纯 HttpOnly Session Cookie + Redis secondaryStorage，关闭 cookieCache 确保禁用用户与踢出会话在下一请求立即生效。",
    params: { _splat: "auth-and-sessions" },
  },
  {
    index: "03",
    icon: Network,
    badge: "ADR-0004",
    title: "PostgreSQL ltree 无限级组织树",
    description:
      "以原生 ltree 路径与 GiST 索引承载部门层级，事务级 Advisory Lock 保障节点移动原子无环。",
    params: { _splat: "org-rbac-datascope" },
  },
  {
    index: "04",
    icon: Shield,
    badge: "ADR-0004",
    title: "五级 Data Scope 与防提权防线",
    description:
      "统一 buildDataScopeFilter 覆盖读写变更，支持多角色并集、Fail-Closed 默认拒绝，以及严格的 Super Admin 保护。",
    params: { _splat: "org-rbac-datascope" },
  },
  {
    index: "05",
    icon: Lock,
    badge: "ADR-0005",
    title: "代码即权限与静态路由安全",
    description:
      "在 @workspace/shared 声明 PERMISSION_CATALOG 单一真相源，配合 TanStack Router 静态路由与 Redis 权限快照精准失效。",
    params: { _splat: "org-rbac-datascope" },
  },
  {
    index: "06",
    icon: FileCode2,
    badge: "ADR-0007",
    title: "零耦合静态文档站与 AI 输出",
    description:
      "apps/web 基于 Fumadocs + TanStack Start 静态预渲染，内置中文全文检索、Markdown 原文与 /llms.txt 索引。",
    params: { _splat: "deployment" },
  },
] as const;

function HomePage() {
  return (
    <HomeLayout {...homeOptions()}>
      <main className="flex flex-1 flex-col">
        {/* Hero Blueprint Section */}
        <section
          onMouseMove={updateSpotlightCoords}
          className="geek-spotlight border-fd-border/80 relative overflow-hidden border-b"
        >
          <div
            aria-hidden="true"
            className="bg-geek-grid pointer-events-none absolute inset-0 -z-20"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(60%_50%_at_50%_0%,color-mix(in_srgb,#369DAD_18%,transparent),transparent_72%)]"
          />
          {/* Subtle Horizontal Scanline Sweep */}
          <div
            aria-hidden="true"
            className="animate-hero-scan pointer-events-none absolute inset-x-0 top-0 -z-10 h-24 bg-linear-to-b from-transparent via-[#369DAD]/10 to-transparent"
          />

          <div className="border-fd-border/80 relative mx-auto w-full max-w-(--fd-layout-width,1400px) border-x">
            {/* Corner Blueprint Crosshairs */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -top-2.5 -left-1.5 font-mono text-xs text-[#369DAD] select-none"
            >
              +
            </span>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -top-2.5 -right-1.5 font-mono text-xs text-[#369DAD] select-none"
            >
              +
            </span>

            <div className="grid gap-10 px-6 py-14 md:px-8 md:py-20 lg:grid-cols-12 lg:items-center lg:gap-10">
              <div className="flex flex-col items-start gap-6 lg:col-span-7">
                {/* System Status Pill */}
                <div className="inline-flex items-center gap-2 rounded-md border border-[#369DAD]/40 bg-[#193B59]/10 px-3 py-1 font-mono text-[11px] font-medium tracking-wide text-[#193B59] dark:bg-[#193B59]/45 dark:text-[#EFF2F4]">
                  <span className="relative flex size-2" aria-hidden="true">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#369DAD] opacity-75" />
                    <span className="relative inline-flex size-2 rounded-full bg-[#369DAD]" />
                  </span>
                  SYS // TANSTACK START · HONO · POSTGRESQL 17
                </div>

                <h1 className="text-fd-foreground text-3xl font-bold tracking-tight sm:text-4xl lg:text-[46px] lg:leading-[1.13]">
                  边界清晰的企业级 RBAC
                  <span className="mt-1 block bg-linear-to-r from-[#193B59] via-[#369DAD] to-[#193B59] bg-clip-text text-transparent dark:from-[#EFF2F4] dark:via-[#369DAD] dark:to-[#369DAD]">
                    后台管理平台与工程底座
                  </span>
                </h1>

                <p className="text-fd-muted-foreground max-w-2xl text-sm leading-relaxed sm:text-base">
                  TanStack Admin 采用独立 Hono API、OpenAPI 3.1 静态契约、Better Auth
                  双平面会话治理、PostgreSQL{" "}
                  <code className="rounded border border-[#84929F]/35 bg-[#EFF2F4] px-1.5 py-0.5 font-mono text-[13px] text-[#193B59] dark:bg-[#19232D] dark:text-[#369DAD]">
                    ltree
                  </code>{" "}
                  组织树与五级 Data Scope 行级隔离，单租户优先落地并为多租户 SaaS 演进预留清晰边界。
                </p>

                {/* Primary Actions */}
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Link
                    to="/docs/$"
                    params={DOCS_ROOT_PARAMS}
                    className="group inline-flex items-center gap-2 rounded-md border border-[#193B59] bg-[#193B59] px-5 py-2.5 text-sm font-medium text-[#EFF2F4] shadow-sm transition-all hover:border-[#369DAD] hover:bg-[#19232D] active:scale-[0.98] dark:border-[#369DAD] dark:bg-[#369DAD] dark:text-[#10171E] dark:hover:bg-[#369DAD]/90"
                  >
                    <BookOpen className="size-4" aria-hidden="true" />
                    浏览技术文档
                    <ArrowRight
                      className="size-4 transition-transform duration-150 group-hover:translate-x-0.5"
                      aria-hidden="true"
                    />
                  </Link>
                  <Link
                    to="/docs/$"
                    params={GETTING_STARTED_PARAMS}
                    className="border-fd-border bg-fd-card text-fd-foreground inline-flex items-center gap-2 rounded-md border px-5 py-2.5 text-sm font-medium transition-all hover:border-[#369DAD] hover:text-[#193B59] active:scale-[0.98] dark:hover:text-[#369DAD]"
                  >
                    <Terminal className="size-4 text-[#369DAD]" aria-hidden="true" />
                    快速开始
                  </Link>
                  <a
                    href={localAdminUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-fd-muted-foreground hover:text-fd-foreground inline-flex items-center gap-1.5 rounded-md px-3 py-2.5 font-mono text-xs font-medium transition-colors"
                  >
                    ADMIN_CONSOLE
                    <ExternalLink className="size-3.5 text-[#369DAD]" aria-hidden="true" />
                  </a>
                </div>
              </div>

              <div className="lg:col-span-5">
                <HomeTerminal />
              </div>
            </div>

            {/* Hairline Telemetry Metrics Strip */}
            <dl className="bg-fd-border/80 border-fd-border/80 grid grid-cols-2 gap-px border-t sm:grid-cols-4">
              {HERO_TELEMETRY.map((item) => (
                <div
                  key={item.code}
                  onMouseMove={updateSpotlightCoords}
                  className="geek-spotlight bg-fd-card/90 flex flex-col gap-1 px-6 py-4 transition-colors md:px-8"
                >
                  <span className="font-mono text-[10px] font-semibold tracking-widest text-[#369DAD]">
                    {item.code}
                  </span>
                  <dd className="text-fd-foreground font-mono text-xl font-bold tracking-tight tabular-nums">
                    {item.value}
                  </dd>
                  <dt className="text-fd-muted-foreground text-xs">{item.label}</dt>
                </div>
              ))}
            </dl>
          </div>
        </section>

        {/* Core Capabilities Matrix + Interactive Data Scope Lab */}
        <section className="border-fd-border/80 border-b">
          <div className="border-fd-border/80 mx-auto w-full max-w-(--fd-layout-width,1400px) border-x">
            <div className="border-fd-border/80 flex flex-col justify-between gap-4 border-b px-6 py-10 md:flex-row md:items-end md:px-8">
              <div className="max-w-2xl">
                <p className="mb-2 font-mono text-[11px] font-semibold tracking-widest text-[#369DAD] uppercase">
                  [ 01 / ARCHITECTURE DECISIONS ]
                </p>
                <h2 className="text-fd-foreground text-2xl font-bold tracking-tight sm:text-3xl">
                  以架构决策驱动的核心能力
                </h2>
                <p className="text-fd-muted-foreground mt-2 text-sm leading-relaxed">
                  每一项核心机制均对应仓库内的正式 ADR 记录与真实 PostgreSQL + Redis Testcontainers
                  集成测试，拒绝隐式魔法与脆弱耦合。
                </p>
              </div>
              <Link
                to="/docs/$"
                params={ARCHITECTURE_PARAMS}
                className="inline-flex shrink-0 items-center gap-1.5 font-mono text-xs font-medium text-[#193B59] transition-colors hover:text-[#369DAD] dark:text-[#369DAD]"
              >
                READ_ALL_ADRS
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            </div>

            <div className="bg-fd-border/80 grid gap-px sm:grid-cols-2 lg:grid-cols-3">
              {CAPABILITIES.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.title}
                    to="/docs/$"
                    params={item.params}
                    onMouseMove={updateSpotlightCoords}
                    className="geek-spotlight group bg-fd-card hover:bg-fd-accent/45 relative flex flex-col justify-between p-6 transition-colors duration-150"
                  >
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 top-0 h-0.5 origin-left scale-x-0 bg-[#369DAD] transition-transform duration-200 group-hover:scale-x-100"
                    />
                    <div>
                      <div className="mb-4 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="inline-flex size-8.5 items-center justify-center rounded-md border border-[#369DAD]/30 bg-[#193B59]/10 text-[#193B59] transition-all duration-200 group-hover:border-[#369DAD] group-hover:bg-[#193B59] group-hover:text-[#EFF2F4] dark:bg-[#193B59]/40 dark:text-[#369DAD]">
                            <Icon className="size-4" aria-hidden="true" />
                          </span>
                          <span className="font-mono text-xs font-semibold text-[#84929F] tabular-nums">
                            {item.index}
                          </span>
                        </div>
                        <span className="bg-fd-muted/70 text-fd-muted-foreground rounded border border-[#84929F]/30 px-2 py-0.5 font-mono text-[10px] font-medium">
                          {item.badge}
                        </span>
                      </div>
                      <h3 className="text-fd-foreground text-base font-semibold tracking-tight transition-colors group-hover:text-[#193B59] dark:group-hover:text-[#369DAD]">
                        {item.title}
                      </h3>
                      <p className="text-fd-muted-foreground mt-2 text-sm leading-relaxed">
                        {item.description}
                      </p>
                    </div>
                    <span className="mt-5 inline-flex items-center gap-1 font-mono text-xs font-medium text-[#369DAD]">
                      INSPECT_DOC
                      <ArrowRight
                        className="size-3.5 transition-transform duration-150 group-hover:translate-x-1"
                        aria-hidden="true"
                      />
                    </span>
                  </Link>
                );
              })}
            </div>

            {/* Tech Stack Logo & Icon Showcase */}
            <TechStackShowcase />
          </div>
        </section>

        {/* Interactive Monorepo Topology */}
        <InteractiveTopology />

        {/* High-Density Interactive Docs Directory */}
        <DocsDirectory />

        {/* Footer */}
        <footer className="border-fd-border/80 mt-auto border-t bg-[#19232D] text-[#EFF2F4]">
          <div className="mx-auto flex w-full max-w-(--fd-layout-width,1400px) flex-col justify-between gap-6 px-6 py-10 md:flex-row md:items-center md:px-8">
            <div className="flex flex-col gap-1.5">
              <div className="inline-flex items-center gap-2.5 text-sm font-semibold">
                <span className="inline-flex size-6 items-center justify-center rounded-md border border-[#369DAD]/40 bg-[#193B59]">
                  <ShieldCheck className="size-3.5 text-[#369DAD]" aria-hidden="true" />
                </span>
                <span>{appName}</span>
                <span className="font-mono text-[11px] font-normal text-[#84929F]">
                  // DOCS_NODE
                </span>
              </div>
              <p className="text-xs text-[#84929F]">
                企业级 RBAC 后台管理平台文档站 · Fumadocs on TanStack Start 静态预渲染
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-xs text-[#84929F]">
              <Link
                to="/docs/$"
                params={DOCS_ROOT_PARAMS}
                className="transition-colors hover:text-[#EFF2F4]"
              >
                技术文档
              </Link>
              <Link
                to="/docs/$"
                params={GETTING_STARTED_PARAMS}
                className="transition-colors hover:text-[#EFF2F4]"
              >
                快速开始
              </Link>
              <a
                href={localAdminUrl}
                target="_blank"
                rel="noreferrer"
                className="transition-colors hover:text-[#369DAD]"
              >
                后台工作台
              </a>
              <a
                href={localApiReferenceUrl}
                target="_blank"
                rel="noreferrer"
                className="transition-colors hover:text-[#369DAD]"
              >
                Scalar API
              </a>
              <a href="/llms.txt" className="transition-colors hover:text-[#369DAD]">
                /llms.txt
              </a>
              <a href="/llms-full.txt" className="transition-colors hover:text-[#369DAD]">
                /llms-full.txt
              </a>
            </div>
          </div>
        </footer>
      </main>
    </HomeLayout>
  );
}
