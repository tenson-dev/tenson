import { Link } from "@tanstack/react-router";
import { ArrowRight, Boxes, Database, ExternalLink, Radio } from "lucide-react";
import { useState } from "react";

import { updateSpotlightCoords } from "@/components/spotlight-card";
import { localAdminUrl, localApiReferenceUrl } from "@/lib/shared";

type PlaneId = "all" | "web" | "admin" | "api";

interface WorkspacePlane {
  id: Exclude<PlaneId, "all">;
  tag: string;
  name: string;
  port: string;
  role: string;
  boundary: string;
  stack: string;
  detail: string;
  trace: string;
  activePackages: readonly string[];
  activeInfra: readonly string[];
  href?: string;
}

const WORKSPACE_LAYERS: readonly WorkspacePlane[] = [
  {
    id: "web",
    tag: "PLANE_01 // STATIC",
    name: "apps/web",
    port: ":3002",
    role: "项目官网与文档站",
    boundary: "独立静态构建 · 零后端耦合",
    stack: "Fumadocs · TanStack Start · MDX",
    detail: "完全脱离数据库与 Redis 独立构建，输出可直接托管至边缘节点的静态产物与 llms.txt。",
    trace: "BUILD_TIME_MDX → STATIC_HTML + /api/search + /llms.txt (ZERO DB / REDIS ACCESS)",
    activePackages: [],
    activeInfra: [],
    href: undefined,
  },
  {
    id: "admin",
    tag: "PLANE_02 // CONSOLE",
    name: "apps/admin",
    port: ":3000",
    role: "企业级后台工作台",
    boundary: "同源 /api 代理 → apps/api",
    stack: "TanStack Start · React 19 · shadcn/ui",
    detail: "通过同源 /api 代理访问后端，基于静态生成的 @workspace/api-client 进行端到端类型校验。",
    trace: "BROWSER → SAME_ORIGIN /api PROXY → apps/api (:3001) · ZERO DIRECT DB IMPORTS",
    activePackages: [
      "@workspace/shared",
      "@workspace/auth",
      "@workspace/api-client",
      "@workspace/ui",
    ],
    activeInfra: [],
    href: localAdminUrl,
  },
  {
    id: "api",
    tag: "PLANE_03 // CORE_API",
    name: "apps/api",
    port: ":3001",
    role: "独立业务与认证服务",
    boundary: "唯一安全边界与数据入口",
    stack: "Hono · Zod OpenAPI · Better Auth · Drizzle",
    detail:
      "唯一安全边界，负责 Session 校验、RBAC 鉴权、Data Scope 行级过滤与 Scalar /reference 文档。",
    trace: "SESSION_COOKIE → REDIS_STORE → RBAC_SNAPSHOT → buildDataScopeFilter() → PG17/S3",
    activePackages: ["@workspace/shared", "@workspace/db", "@workspace/auth"],
    activeInfra: ["PostgreSQL 17 + ltree", "Redis 7", "RustFS / S3", "BullMQ", "OpenTelemetry"],
    href: localApiReferenceUrl,
  },
];

const SHARED_PACKAGES = [
  {
    name: "@workspace/shared",
    summary: "Zod v4 契约、错误码、PERMISSION_CATALOG、递归脱敏与 Tiptap AST 校验",
  },
  {
    name: "@workspace/db",
    summary: "Drizzle Schema、ltree 组织树、AES-256-GCM 加密/盲索引与 Data Scope",
  },
  {
    name: "@workspace/auth",
    summary: "严格拆分的 ./server 认证工厂与 ./client 浏览器客户端",
  },
  {
    name: "@workspace/api-client",
    summary: "基于 openapi.json 静态生成的 openapi-fetch + React Query SDK",
  },
  {
    name: "@workspace/ui",
    summary: "apps/admin 使用的 shadcn/ui 与 Tiptap 3 共享组件库",
  },
] as const;

const INFRA_STACK = [
  "PostgreSQL 17 + ltree",
  "Redis 7",
  "RustFS / S3",
  "BullMQ",
  "OpenTelemetry",
] as const;

export function InteractiveTopology() {
  const [activePlane, setActivePlane] = useState<PlaneId>("all");

  const selectedLayer = WORKSPACE_LAYERS.find((layer) => layer.id === activePlane);

  function isPackageHighlighted(pkgName: string) {
    if (!selectedLayer) return true;
    return selectedLayer.activePackages.includes(pkgName);
  }

  function isInfraHighlighted(infraName: string) {
    if (!selectedLayer) return true;
    return selectedLayer.activeInfra.includes(infraName);
  }

  return (
    <section className="border-fd-border/80 bg-fd-muted/25 border-b">
      <div className="border-fd-border/80 mx-auto w-full max-w-(--fd-layout-width,1400px) border-x">
        {/* Header */}
        <div className="border-fd-border/80 flex flex-col justify-between gap-4 border-b px-6 py-10 md:flex-row md:items-end md:px-8">
          <div className="max-w-2xl">
            <p className="mb-2 font-mono text-[11px] font-semibold tracking-widest text-[#369DAD] uppercase">
              [ 02 / INTERACTIVE MONOREPO TOPOLOGY ]
            </p>
            <h2 className="text-fd-foreground text-2xl font-bold tracking-tight sm:text-3xl">
              清晰解耦的三端运行平面
            </h2>
            <p className="text-fd-muted-foreground mt-2 text-sm leading-relaxed">
              点击任意应用节点，实时追踪其合法的依赖链路、共享包边界与基础设施访问权限。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(["all", "web", "admin", "api"] as const).map((plane) => {
              const active = activePlane === plane;
              return (
                <button
                  key={plane}
                  type="button"
                  onClick={() => setActivePlane(plane)}
                  className={`cursor-pointer rounded-md border px-2.5 py-1 font-mono text-[11px] font-medium transition-all ${
                    active
                      ? "border-[#193B59] bg-[#193B59] text-[#EFF2F4] dark:border-[#369DAD] dark:bg-[#369DAD] dark:text-[#10171E]"
                      : "border-fd-border bg-fd-card text-fd-muted-foreground hover:border-[#369DAD]"
                  }`}
                >
                  {plane === "all" ? "ALL_PLANES" : `apps/${plane}`}
                </button>
              );
            })}
            <Link
              to="/docs/$"
              params={{ _splat: "architecture" }}
              className="ml-1 inline-flex shrink-0 items-center gap-1 font-mono text-xs font-medium text-[#193B59] transition-colors hover:text-[#369DAD] dark:text-[#369DAD]"
            >
              ADR-0001~0007
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>

        {/* 3 Clickable Runtime Planes */}
        <div className="bg-fd-border/80 grid gap-px md:grid-cols-3">
          {WORKSPACE_LAYERS.map((app) => {
            const isSelected = activePlane === app.id;
            const isDimmed = activePlane !== "all" && !isSelected;
            return (
              <div
                key={app.name}
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                onMouseMove={updateSpotlightCoords}
                onClick={() => setActivePlane(isSelected ? "all" : app.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setActivePlane(isSelected ? "all" : app.id);
                  }
                }}
                className={`geek-spotlight bg-fd-card relative flex cursor-pointer flex-col justify-between p-6 text-left transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-[#369DAD] ${
                  isSelected
                    ? "bg-fd-accent/55"
                    : isDimmed
                      ? "opacity-55 hover:opacity-90"
                      : "hover:bg-fd-accent/30"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`absolute inset-x-0 top-0 h-0.5 bg-[#369DAD] transition-transform duration-200 ${
                    isSelected ? "scale-x-100" : "scale-x-0"
                  }`}
                />
                <div>
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-semibold tracking-wider text-[#369DAD]">
                      {app.tag}
                    </span>
                    <span className="bg-fd-muted/60 text-fd-foreground inline-flex items-center gap-1.5 rounded border border-[#84929F]/30 px-2 py-0.5 font-mono text-[11px] tabular-nums">
                      <span
                        className={`size-1.5 rounded-full bg-[#369DAD] ${
                          isSelected ? "animate-ping" : ""
                        }`}
                        aria-hidden="true"
                      />
                      {app.port}
                    </span>
                  </div>
                  <div className="text-fd-foreground font-mono text-base font-bold">{app.name}</div>
                  <p className="mt-1 text-sm font-medium text-[#193B59] dark:text-[#369DAD]">
                    {app.role}
                  </p>
                  <p className="mt-2 font-mono text-[11px] text-[#84929F]">{app.stack}</p>
                  <p className="text-fd-muted-foreground mt-3 text-sm leading-relaxed">
                    {app.detail}
                  </p>
                </div>

                <div className="border-fd-border/80 mt-5 flex items-center justify-between gap-2 border-t pt-3.5 text-xs">
                  <span className="font-mono text-[11px] text-[#84929F]">{app.boundary}</span>
                  {app.href && (
                    <a
                      href={app.href}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(event) => event.stopPropagation()}
                      className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] font-medium text-[#369DAD] hover:underline"
                    >
                      OPEN
                      <ExternalLink className="size-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Live Trace & Animated Data-Flow Bus */}
        <div className="border-fd-border/80 bg-fd-muted/50 relative flex flex-wrap items-center justify-between gap-3 overflow-hidden border-y px-6 py-3 md:px-8">
          <div className="text-fd-foreground inline-flex items-center gap-2 font-mono text-xs font-semibold">
            <Radio className="size-3.5 text-[#369DAD]" aria-hidden="true" />
            <span>TRACE_BUS</span>
            <span className="text-fd-border" aria-hidden="true">
              //
            </span>
            <span className="font-normal text-[#193B59] dark:text-[#369DAD]">
              {selectedLayer
                ? selectedLayer.trace
                : "点击上方 apps/web、apps/admin 或 apps/api 高亮对应依赖链路"}
            </span>
          </div>

          {/* Animated SVG Flow Line */}
          <svg
            aria-hidden="true"
            className="hidden h-3 w-36 shrink-0 lg:block"
            viewBox="0 0 144 12"
            fill="none"
          >
            <line
              x1="0"
              y1="6"
              x2="144"
              y2="6"
              stroke="#84929F"
              strokeOpacity="0.3"
              strokeWidth="1"
            />
            <line
              x1="0"
              y1="6"
              x2="144"
              y2="6"
              stroke="#369DAD"
              strokeWidth="1.5"
              strokeDasharray="6 12"
              className="animate-dash-flow"
            />
          </svg>
        </div>

        {/* 5 Shared Packages Hairline Grid */}
        <div className="border-fd-border/80 bg-fd-muted/30 flex items-center justify-between border-b px-6 py-2.5 md:px-8">
          <div className="text-fd-foreground inline-flex items-center gap-2 font-mono text-[11px] font-semibold">
            <Boxes className="size-3.5 text-[#369DAD]" aria-hidden="true" />
            SHARED_PACKAGES // packages/*
          </div>
          <span className="font-mono text-[10px] text-[#84929F]">
            {selectedLayer
              ? `ACTIVE: ${selectedLayer.activePackages.length} / ${SHARED_PACKAGES.length}`
              : "PNPM WORKSPACE · TURBOREPO"}
          </span>
        </div>

        <div className="bg-fd-border/80 grid gap-px sm:grid-cols-2 lg:grid-cols-5">
          {SHARED_PACKAGES.map((pkg) => {
            const highlighted = isPackageHighlighted(pkg.name);
            return (
              <div
                key={pkg.name}
                onMouseMove={updateSpotlightCoords}
                className={`geek-spotlight bg-fd-card relative p-4 transition-all duration-200 ${
                  highlighted
                    ? selectedLayer
                      ? "bg-fd-accent/45"
                      : "hover:bg-fd-accent/35"
                    : "opacity-35"
                }`}
              >
                {selectedLayer && highlighted && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 top-0 h-0.5 bg-[#369DAD]"
                  />
                )}
                <div className="flex items-center justify-between gap-1">
                  <span className="text-fd-foreground font-mono text-xs font-semibold">
                    {pkg.name}
                  </span>
                  {selectedLayer && highlighted && (
                    <span className="size-1.5 rounded-full bg-[#369DAD]" aria-hidden="true" />
                  )}
                </div>
                <p className="text-fd-muted-foreground mt-1.5 text-xs leading-relaxed">
                  {pkg.summary}
                </p>
              </div>
            );
          })}
        </div>

        {/* Dark Graphite Infrastructure Telemetry Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[#19232D] px-6 py-3.5 text-[#EFF2F4] md:px-8">
          <div className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold tracking-wider text-[#84929F]">
            <Database className="size-3.5 text-[#369DAD]" aria-hidden="true" />
            INFRA_LAYER
            {selectedLayer && selectedLayer.activeInfra.length === 0 && (
              <span className="rounded bg-[#369DAD]/15 px-1.5 py-0.5 text-[10px] text-[#369DAD]">
                NO DIRECT ACCESS
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {INFRA_STACK.map((infra) => {
              const highlighted = isInfraHighlighted(infra);
              return (
                <span
                  key={infra}
                  className={`rounded border px-2.5 py-0.5 font-mono text-[11px] transition-all duration-200 ${
                    highlighted
                      ? selectedLayer
                        ? "border-[#369DAD] bg-[#193B59] text-[#EFF2F4]"
                        : "border-[#84929F]/25 bg-[#193B59]/45 text-[#EFF2F4]"
                      : "border-[#84929F]/15 bg-[#141D26] text-[#84929F]/45"
                  }`}
                >
                  {infra}
                </span>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
