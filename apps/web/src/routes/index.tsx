import { createFileRoute, Link } from "@tanstack/react-router";
import { HomeLayout } from "fumadocs-ui/layouts/home";
import {
  ArrowRight,
  BookOpen,
  Code2,
  Database,
  ExternalLink,
  FileCode2,
  GitBranch,
  KeyRound,
  Layers,
  Lock,
  Network,
  Server,
  Shield,
  Terminal,
} from "lucide-react";

import { homeOptions } from "@/lib/layout.shared";
import { localAdminUrl, localApiReferenceUrl } from "@/lib/shared";

export const Route = createFileRoute("/")({
  component: HomePage,
});

const DOCS_ROOT_PARAMS = { _splat: "" } as const;
const GETTING_STARTED_PARAMS = { _splat: "getting-started" } as const;
const ARCHITECTURE_PARAMS = { _splat: "architecture" } as const;

const CAPABILITIES = [
  {
    icon: Server,
    badge: "ADR-0001 / 0002",
    title: "独立 Hono API 与 OpenAPI 3.1 契约",
    description:
      "业务后端独立部署于 apps/api，基于 @hono/zod-openapi 导出静态契约并生成扁平强类型 SDK，同时提供 Scalar /reference 交互文档。",
    params: { _splat: "api-and-conventions" },
  },
  {
    icon: KeyRound,
    badge: "ADR-0003",
    title: "Better Auth 双平面与零窗口吊销",
    description:
      "纯 HttpOnly Session Cookie + Redis secondaryStorage，关闭 cookieCache 确保禁用用户与踢出会话在下一请求立即生效。",
    params: { _splat: "auth-and-sessions" },
  },
  {
    icon: Network,
    badge: "ADR-0004",
    title: "PostgreSQL ltree 无限级组织树",
    description:
      "以原生 ltree 路径与 GiST 索引承载部门层级，事务级 Advisory Lock 保障节点移动原子无环。",
    params: { _splat: "org-rbac-datascope" },
  },
  {
    icon: Shield,
    badge: "ADR-0004",
    title: "五级 Data Scope 与防提权防线",
    description:
      "统一 buildDataScopeFilter 覆盖读写变更，支持多角色并集、Fail-Closed 默认拒绝，以及严格的 Super Admin 保护。",
    params: { _splat: "org-rbac-datascope" },
  },
  {
    icon: Lock,
    badge: "ADR-0005",
    title: "代码即权限与静态路由安全",
    description:
      "在 @workspace/shared 声明 PERMISSION_CATALOG 单一真相源，配合 TanStack Router 静态路由与 Redis 权限快照精准失效。",
    params: { _splat: "org-rbac-datascope" },
  },
  {
    icon: FileCode2,
    badge: "ADR-0007",
    title: "零耦合静态文档站与 AI 输出",
    description:
      "apps/web 基于 Fumadocs + TanStack Start 静态预渲染，内置中文全文检索、Markdown 原文与 /llms.txt 索引。",
    params: { _splat: "deployment" },
  },
] as const;

const WORKSPACE_LAYERS = [
  {
    name: "apps/web",
    port: ":3002",
    role: "项目官网与文档站",
    stack: "Fumadocs · TanStack Start · MDX · 静态预渲染",
    detail: "完全脱离数据库与 Redis 独立构建，输出可直接托管至边缘节点的静态产物与 llms.txt。",
  },
  {
    name: "apps/admin",
    port: ":3000",
    role: "企业级后台工作台",
    stack: "TanStack Start · React 19 · Tailwind v4 · shadcn/ui",
    detail: "通过同源 /api 代理访问后端，基于静态生成的 @workspace/api-client 进行端到端类型校验。",
  },
  {
    name: "apps/api",
    port: ":3001",
    role: "独立业务与认证服务",
    stack: "Hono · Zod OpenAPI · Better Auth · Drizzle ORM",
    detail:
      "唯一安全边界，负责 Session 校验、RBAC 鉴权、Data Scope 行级过滤与 Scalar /reference 文档。",
  },
] as const;

const SHARED_PACKAGES = [
  {
    name: "@workspace/shared",
    summary: "Zod v4 契约、错误码、PERMISSION_CATALOG、递归敏感脱敏与 Tiptap JSON AST 校验",
  },
  {
    name: "@workspace/db",
    summary: "Drizzle Schema、ltree 组织树、AES-256-GCM 字段加解密/盲索引与 buildDataScopeFilter",
  },
  { name: "@workspace/auth", summary: "严格拆分的 ./server 认证工厂与 ./client 浏览器客户端" },
  {
    name: "@workspace/api-client",
    summary: "基于 openapi.json 静态生成的 openapi-fetch + React Query SDK",
  },
  { name: "@workspace/ui", summary: "apps/admin 使用的 shadcn/ui 与 Tiptap 3 共享组件库" },
] as const;

const QUICK_DOCS = [
  {
    title: "项目概览",
    description: "核心定位、技术选型、Monorepo 结构与单租户优先演进路线。",
    params: { _splat: "" },
  },
  {
    title: "快速开始",
    description: "5 分钟完成 Docker 基础设施、数据库迁移、默认种子用户与本地启动。",
    params: { _splat: "getting-started" },
  },
  {
    title: "系统架构与 ADR",
    description: "完整梳理 ADR-0001 至 ADR-0007 的关键架构权衡与边界约束。",
    params: { _splat: "architecture" },
  },
  {
    title: "认证与会话治理",
    description: "纯 Cookie 会话、登录限流、人机验证与模拟登录（Impersonation）设计。",
    params: { _splat: "auth-and-sessions" },
  },
  {
    title: "组织树与 RBAC",
    description: "ltree 组织树、五级 Data Scope、批量校验优化、权限快照失效与防提权规则。",
    params: { _splat: "org-rbac-datascope" },
  },
  {
    title: "审计日志与字段加密",
    description: "双层 Audit Log 与 microdiff 差异抽屉、模拟登录溯源、AES-256-GCM 密钥环与盲索引。",
    params: { _splat: "audit-and-crypto" },
  },
  {
    title: "接口安全、限流与幂等",
    description: "路径级 CSP、Hono 内置中间件、Redis 分级限流与 Idempotency-Key 并发防重。",
    params: { _splat: "api-security" },
  },
  {
    title: "数据字典与系统参数",
    description: "Redis 按键缓存与精准失效、内置参数行锁保护及 fail-open 自动降级读取。",
    params: { _splat: "dicts-and-configs" },
  },
  {
    title: "通知公告与富文本",
    description: "PostgreSQL jsonb、严格 AST 白名单、默认零媒体扩展编辑器与幂等收件箱。",
    params: { _splat: "notices-and-richtext" },
  },
  {
    title: "实时推送（SSE）",
    description:
      "多副本 Redis Pub/Sub SSE 总线、断连泄漏防护、@microsoft/fetch-event-source 与无缓冲穿透。",
    params: { _splat: "realtime-sse" },
  },
  {
    title: "系统与缓存监控",
    description: "在线会话强退、非阻塞 SCAN/UNLINK 缓存治理、静态主机遥测缓存与 ECharts 面板。",
    params: { _splat: "system-monitor" },
  },
  {
    title: "定时任务与 BullMQ",
    description:
      "BullMQ Job Scheduler 防重调度、白名单处理器注册表、AbortSignal 超时中止与邮件告警。",
    params: { _splat: "async-jobs-and-scheduler" },
  },
  {
    title: "对象存储与 Excel IO",
    description:
      "S3 批量删错拦截与孤儿补偿、流式导出 OWASP 公式中和、fflate Zip Bomb 防护与五阶段导入。",
    params: { _splat: "storage-and-excel-io" },
  },
  {
    title: "前端工程与共享组件",
    description:
      "TanStack Form + Zod 单栈、部分受控 DataTable、mergePartClassName 与 SSR 水合防护。",
    params: { _splat: "frontend-and-ui" },
  },
  {
    title: "API 契约、术语与门禁",
    description: "OpenAPI 3.1 静态生成管线、Scalar /reference 入口、领域术语与自动化质量门禁。",
    params: { _splat: "api-and-conventions" },
  },
  {
    title: "可观测性与异常告警",
    description: "Pino 脱敏结构化日志、OpenTelemetry 慢 SQL 与全链路追踪、Sentry SourceMap 闭环。",
    params: { _splat: "observability" },
  },
  {
    title: "代码生成脚手架",
    description: "Plop CLI 一键生成合规垂直切片模块，支持 Drizzle 表推导与开箱编译回归验证。",
    params: { _splat: "scaffolding" },
  },
  {
    title: "部署与托管指南",
    description: "turbo prune 多阶段容器、发版前独立迁移、优雅停机、PgBouncer 扩容与 CI/CD 门禁。",
    params: { _splat: "deployment" },
  },
] as const;

const QUICK_START_COMMANDS = [
  "# 1. 准备环境变量与依赖",
  "cp .env.example .env && pnpm install",
  "",
  "# 2. 启动 PostgreSQL 17 / Redis 7 / RustFS 并初始化数据",
  "pnpm infra:up && pnpm db:migrate && pnpm db:seed",
  "",
  "# 3. 启动 API (:3001) + Admin (:3000)，或单独启动文档站 (:3002)",
  "pnpm dev",
  "pnpm dev:web",
].join("\n");

function HomePage() {
  return (
    <HomeLayout {...homeOptions()}>
      <main className="flex flex-1 flex-col">
        {/* Hero */}
        <section className="border-fd-border relative overflow-hidden border-b">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(60%_50%_at_50%_0%,color-mix(in_oklab,var(--color-fd-primary)_14%,transparent),transparent_75%)]"
          />
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-6 py-16 md:py-24 lg:grid lg:grid-cols-12 lg:items-center lg:gap-12">
            <div className="flex flex-col items-start gap-6 lg:col-span-7">
              <span className="border-fd-border bg-fd-card text-fd-muted-foreground inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium">
                <Layers className="text-fd-primary size-3.5" aria-hidden="true" />
                Enterprise RBAC Monorepo · TanStack Start + Hono + PostgreSQL
              </span>
              <h1 className="text-fd-foreground text-3xl font-bold tracking-tight sm:text-4xl lg:text-5xl lg:leading-[1.15]">
                边界清晰的企业级 RBAC
                <span className="text-fd-primary block">后台管理平台与工程底座</span>
              </h1>
              <p className="text-fd-muted-foreground max-w-2xl text-base leading-relaxed sm:text-lg">
                TanStack Admin 采用独立 Hono API、OpenAPI 3.1 静态契约、Better Auth
                双平面会话治理、PostgreSQL{" "}
                <code className="bg-fd-muted rounded px-1.5 py-0.5 text-sm">ltree</code>{" "}
                组织树与五级 Data Scope 行级隔离，单租户优先落地并为多租户 SaaS 演进预留清晰边界。
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Link
                  to="/docs/$"
                  params={DOCS_ROOT_PARAMS}
                  className="bg-fd-primary text-fd-primary-foreground inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-medium transition-opacity hover:opacity-90"
                >
                  <BookOpen className="size-4" aria-hidden="true" />
                  浏览技术文档
                  <ArrowRight className="size-4" aria-hidden="true" />
                </Link>
                <Link
                  to="/docs/$"
                  params={GETTING_STARTED_PARAMS}
                  className="border-fd-border bg-fd-card text-fd-foreground hover:bg-fd-accent inline-flex items-center gap-2 rounded-lg border px-5 py-2.5 text-sm font-medium transition-colors"
                >
                  <Terminal className="size-4" aria-hidden="true" />
                  快速开始
                </Link>
                <a
                  href={localAdminUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="border-fd-border bg-fd-card text-fd-foreground hover:bg-fd-accent inline-flex items-center gap-1.5 rounded-lg border px-4 py-2.5 text-sm font-medium transition-colors"
                >
                  进入后台工作台
                  <ExternalLink className="text-fd-muted-foreground size-3.5" aria-hidden="true" />
                </a>
                <a
                  href="/llms.txt"
                  className="text-fd-muted-foreground hover:text-fd-foreground inline-flex items-center gap-1.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors"
                >
                  <Code2 className="size-4" aria-hidden="true" />
                  llms.txt
                </a>
              </div>
            </div>

            <div className="lg:col-span-5">
              <div className="border-fd-border bg-fd-card overflow-hidden rounded-xl border shadow-sm">
                <div className="border-fd-border bg-fd-muted/40 text-fd-muted-foreground flex items-center justify-between border-b px-4 py-2.5 text-xs">
                  <span className="inline-flex items-center gap-2 font-mono">
                    <Terminal className="size-3.5" aria-hidden="true" />
                    本地一键拉起
                  </span>
                  <span className="font-mono">Node ≥ 22.14 · pnpm 11</span>
                </div>
                <pre className="text-fd-foreground overflow-x-auto p-4 font-mono text-xs leading-relaxed sm:text-[13px]">
                  <code>{QUICK_START_COMMANDS}</code>
                </pre>
                <div className="border-fd-border bg-fd-muted/20 text-fd-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-xs">
                  <span>
                    默认 Super Admin：<code className="text-fd-foreground font-mono">admin</code> /{" "}
                    <code className="text-fd-foreground font-mono">Admin123!</code>
                  </span>
                  <div className="flex items-center gap-3 font-mono">
                    <a
                      href={localAdminUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-fd-foreground hover:text-fd-primary hover:underline"
                    >
                      Admin :3000
                    </a>
                    <span aria-hidden="true">·</span>
                    <a
                      href={localApiReferenceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-fd-foreground hover:text-fd-primary hover:underline"
                    >
                      Scalar /reference
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Core Capabilities */}
        <section className="mx-auto w-full max-w-6xl px-6 py-16">
          <div className="mb-10 max-w-2xl">
            <h2 className="text-fd-foreground text-2xl font-bold tracking-tight sm:text-3xl">
              以架构决策驱动的核心能力
            </h2>
            <p className="text-fd-muted-foreground mt-2 text-sm leading-relaxed sm:text-base">
              每一项核心机制均对应仓库内的正式 ADR 记录与真实 PostgreSQL + Redis Testcontainers
              集成测试，拒绝隐式魔法与脆弱耦合。
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {CAPABILITIES.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.title}
                  to="/docs/$"
                  params={item.params}
                  className="group border-fd-border bg-fd-card hover:border-fd-primary/50 hover:bg-fd-accent/40 flex flex-col justify-between rounded-xl border p-5 transition-colors"
                >
                  <div>
                    <div className="mb-4 flex items-center justify-between">
                      <span className="border-fd-border bg-fd-muted/50 text-fd-primary inline-flex size-9 items-center justify-center rounded-lg border">
                        <Icon className="size-4" aria-hidden="true" />
                      </span>
                      <span className="bg-fd-muted text-fd-muted-foreground rounded-md px-2 py-0.5 font-mono text-[11px]">
                        {item.badge}
                      </span>
                    </div>
                    <h3 className="text-fd-foreground group-hover:text-fd-primary text-base font-semibold">
                      {item.title}
                    </h3>
                    <p className="text-fd-muted-foreground mt-2 text-sm leading-relaxed">
                      {item.description}
                    </p>
                  </div>
                  <span className="text-fd-primary mt-4 inline-flex items-center gap-1 text-xs font-medium">
                    查看文档
                    <ArrowRight
                      className="size-3.5 transition-transform group-hover:translate-x-0.5"
                      aria-hidden="true"
                    />
                  </span>
                </Link>
              );
            })}
          </div>
        </section>

        {/* Monorepo Topology */}
        <section className="border-fd-border bg-fd-muted/20 border-y">
          <div className="mx-auto w-full max-w-6xl px-6 py-16">
            <div className="mb-10 flex flex-col justify-between gap-4 md:flex-row md:items-end">
              <div className="max-w-2xl">
                <h2 className="text-fd-foreground text-2xl font-bold tracking-tight sm:text-3xl">
                  清晰解耦的 Monorepo 拓扑
                </h2>
                <p className="text-fd-muted-foreground mt-2 text-sm leading-relaxed sm:text-base">
                  三端应用各司其职：后台工作台不直连数据库，官网文档站不依赖后端运行时，所有共享契约经由
                  pnpm workspace 与 Turborepo 编排。
                </p>
              </div>
              <Link
                to="/docs/$"
                params={ARCHITECTURE_PARAMS}
                className="text-fd-primary inline-flex items-center gap-1.5 text-sm font-medium hover:underline"
              >
                阅读完整架构与 ADR-0001 ~ 0007
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </div>

            <div className="grid gap-4 md:grid-cols-3">
              {WORKSPACE_LAYERS.map((app) => (
                <div
                  key={app.name}
                  className="border-fd-border bg-fd-card flex flex-col rounded-xl border p-5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-fd-foreground font-mono text-sm font-semibold">
                      {app.name}
                    </span>
                    <span className="border-fd-border bg-fd-muted/60 text-fd-muted-foreground rounded-md border px-2 py-0.5 font-mono text-xs">
                      {app.port}
                    </span>
                  </div>
                  <p className="text-fd-primary mt-1 text-sm font-medium">{app.role}</p>
                  <p className="text-fd-muted-foreground mt-2 font-mono text-xs">{app.stack}</p>
                  <p className="text-fd-muted-foreground mt-3 text-sm leading-relaxed">
                    {app.detail}
                  </p>
                </div>
              ))}
            </div>

            <div className="border-fd-border bg-fd-card mt-6 rounded-xl border p-5">
              <div className="text-fd-foreground mb-3 flex items-center gap-2 text-sm font-semibold">
                <Database className="text-fd-primary size-4" aria-hidden="true" />
                共享工作区包与基础设施
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                {SHARED_PACKAGES.map((pkg) => (
                  <div
                    key={pkg.name}
                    className="border-fd-border/70 bg-fd-muted/30 rounded-lg border p-3"
                  >
                    <div className="text-fd-foreground font-mono text-xs font-semibold">
                      {pkg.name}
                    </div>
                    <p className="text-fd-muted-foreground mt-1 text-xs leading-relaxed">
                      {pkg.summary}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Docs Index & AI Outputs */}
        <section className="mx-auto w-full max-w-6xl px-6 py-16">
          <div className="mb-8 flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
            <div>
              <h2 className="text-fd-foreground text-2xl font-bold tracking-tight">文档导航</h2>
              <p className="text-fd-muted-foreground mt-1 text-sm">
                支持{" "}
                <kbd className="border-fd-border rounded border px-1.5 py-0.5 font-mono text-xs">
                  ⌘K
                </kbd>{" "}
                离线中文全文检索与每页 Markdown 原文复制。
              </p>
            </div>
            <div className="text-fd-muted-foreground flex flex-wrap items-center gap-3 font-mono text-xs">
              <a href="/llms.txt" className="hover:text-fd-foreground hover:underline">
                /llms.txt
              </a>
              <span aria-hidden="true">·</span>
              <a href="/llms-full.txt" className="hover:text-fd-foreground hover:underline">
                /llms-full.txt
              </a>
              <span aria-hidden="true">·</span>
              <a href="/docs.md" className="hover:text-fd-foreground hover:underline">
                /docs.md
              </a>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {QUICK_DOCS.map((doc) => (
              <Link
                key={doc.title}
                to="/docs/$"
                params={doc.params}
                className="group border-fd-border bg-fd-card hover:border-fd-primary/50 hover:bg-fd-accent/40 rounded-xl border p-5 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-fd-foreground group-hover:text-fd-primary text-base font-semibold">
                    {doc.title}
                  </h3>
                  <GitBranch
                    className="text-fd-muted-foreground group-hover:text-fd-primary size-4 shrink-0 transition-colors"
                    aria-hidden="true"
                  />
                </div>
                <p className="text-fd-muted-foreground mt-2 text-sm leading-relaxed">
                  {doc.description}
                </p>
              </Link>
            ))}
          </div>
        </section>

        {/* Footer */}
        <footer className="border-fd-border mt-auto border-t py-8">
          <div className="text-fd-muted-foreground mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-4 px-6 text-xs sm:flex-row">
            <p>TanStack Admin · 企业级 RBAC 后台管理平台文档站（Fumadocs on TanStack Start）</p>
            <div className="flex flex-wrap items-center gap-4">
              <Link to="/docs/$" params={DOCS_ROOT_PARAMS} className="hover:text-fd-foreground">
                技术文档
              </Link>
              <a
                href={localAdminUrl}
                target="_blank"
                rel="noreferrer"
                className="hover:text-fd-foreground"
              >
                后台工作台
              </a>
              <a
                href={localApiReferenceUrl}
                target="_blank"
                rel="noreferrer"
                className="hover:text-fd-foreground"
              >
                Scalar API
              </a>
              <a href="/llms.txt" className="hover:text-fd-foreground">
                llms.txt
              </a>
              <a href="/llms-full.txt" className="hover:text-fd-foreground">
                llms-full.txt
              </a>
            </div>
          </div>
        </footer>
      </main>
    </HomeLayout>
  );
}
