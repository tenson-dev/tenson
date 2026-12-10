import type { ReactNode } from "react";
import { useState } from "react";

import { updateSpotlightCoords } from "@/components/spotlight-card";

interface TechItem {
  id: string;
  name: string;
  tag: string;
  layer: "FRONTEND" | "BACKEND" | "DATA" | "TOOLING";
  role: string;
  icon: ReactNode;
}

const TECH_STACK = [
  {
    id: "tanstack",
    name: "TanStack Start",
    tag: "SSR / ROUTER",
    layer: "FRONTEND",
    role: "全栈 SSR、静态类型安全路由、TanStack Query 与 Form 单栈驱动 apps/admin 与 apps/web",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <path
          d="M12 3L3 7.5L12 12L21 7.5L12 3Z"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinejoin="round"
        />
        <path
          d="M3 12L12 16.5L21 12"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M3 16.5L12 21L21 16.5"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    id: "react",
    name: "React 19",
    tag: "UI RUNTIME",
    layer: "FRONTEND",
    role: "现代并发渲染与 Server Functions 底座，配合 shadcn/ui 与部分受控 DataTable",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="2.1" fill="currentColor" />
        <ellipse cx="12" cy="12" rx="9.5" ry="3.8" stroke="currentColor" strokeWidth="1.5" />
        <ellipse
          cx="12"
          cy="12"
          rx="9.5"
          ry="3.8"
          transform="rotate(60 12 12)"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <ellipse
          cx="12"
          cy="12"
          rx="9.5"
          ry="3.8"
          transform="rotate(120 12 12)"
          stroke="currentColor"
          strokeWidth="1.5"
        />
      </svg>
    ),
  },
  {
    id: "typescript",
    name: "TypeScript",
    tag: "STRICT TYPES",
    layer: "TOOLING",
    role: "端到端强类型契约：从 Drizzle Schema、Zod OpenAPI 到静态生成的 api-client",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="3" stroke="currentColor" strokeWidth="1.75" />
        <path
          d="M7.5 10.5H12.5M10 10.5V16.5"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
        <path
          d="M16.8 11.4C16.3 10.8 15.6 10.5 14.9 10.5C13.9 10.5 13.3 11.1 13.3 11.9C13.3 12.7 13.9 13.1 14.9 13.4C15.9 13.7 16.7 14.1 16.7 15.1C16.7 16 15.9 16.6 14.8 16.6C13.9 16.6 13.2 16.2 12.8 15.6"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    id: "tailwind",
    name: "Tailwind CSS v4",
    tag: "DESIGN TOKENS",
    layer: "FRONTEND",
    role: "CSS-first 主题变量引擎与高性能原子化样式，无缝支撑浅深双色极客主题",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <path
          d="M6.8 10.2C7.6 7.4 9.5 6 12.2 6C15.8 6 16.4 8.7 18.2 9.2C19.4 9.5 20.5 9.1 21.4 8C20.6 10.8 18.7 12.2 16 12.2C12.4 12.2 11.8 9.5 10 9C8.8 8.7 7.7 9.1 6.8 10.2Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M2.6 16C3.4 13.2 5.3 11.8 8 11.8C11.6 11.8 12.2 14.5 14 15C15.2 15.3 16.3 14.9 17.2 13.8C16.4 16.6 14.5 18 11.8 18C8.2 18 7.6 15.3 5.8 14.8C4.6 14.5 3.5 14.9 2.6 16Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    id: "hono",
    name: "Hono + OpenAPI",
    tag: "API BOUNDARY",
    layer: "BACKEND",
    role: "独立轻量 API 运行时，基于 @hono/zod-openapi 自动产出 OpenAPI 3.1 与 Scalar 文档",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <path
          d="M12.5 3C13.2 6.2 10.5 7.8 9.8 10.2C9.2 12 10.2 13.5 11.5 14.2C11.1 12.5 12.4 11.2 13.8 10.5C15.6 12.2 16.8 14.2 16.2 16.8C15.6 19.3 13.4 21 11.2 21C8 21 5.8 18.4 6.2 14.8C6.6 10.6 10.2 7.2 12.5 3Z"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    id: "node-auth",
    name: "Node.js 24",
    tag: "ARGON2ID / SESSION",
    layer: "BACKEND",
    role: "使用 node:crypto 原生 Argon2id 校验密码，通过单一 HttpOnly Cookie 与 PostgreSQL 管理会话",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <path
          d="M12 3L4.5 6.2V11.8C4.5 16.4 7.7 19.9 12 21C16.3 19.9 19.5 16.4 19.5 11.8V6.2L12 3Z"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        <path
          d="M9 12.2L11 14.2L15.2 10"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    id: "drizzle",
    name: "Drizzle ORM",
    tag: "TYPE-SAFE SQL",
    layer: "DATA",
    role: "零魔法 SQL Builder，统一承载组织树迁移、AES-256-GCM 字段加密与行级数据过滤",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <path
          d="M7.5 14.5L11 8.5M12.5 16.5L16.5 9.5M5 18.5L8.5 12.5M16 17.5L19 12.5"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    id: "postgres",
    name: "PostgreSQL 17",
    tag: "LTREE + GIST",
    layer: "DATA",
    role: "会话与凭证摘要存储、原生 ltree 组织树、GiST 索引与 jsonb 富文本存储",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <ellipse cx="12" cy="6.2" rx="7.5" ry="2.8" stroke="currentColor" strokeWidth="1.7" />
        <path
          d="M4.5 6.2V12C4.5 13.6 7.9 14.8 12 14.8C16.1 14.8 19.5 13.6 19.5 12V6.2"
          stroke="currentColor"
          strokeWidth="1.7"
        />
        <path
          d="M4.5 12V17.8C4.5 19.4 7.9 20.6 12 20.6C16.1 20.6 19.5 19.4 19.5 17.8V12"
          stroke="currentColor"
          strokeWidth="1.7"
        />
      </svg>
    ),
  },
  {
    id: "redis",
    name: "Redis 7",
    tag: "CACHE / PUBSUB",
    layer: "DATA",
    role: "Authorization Snapshot、分级限流、请求幂等、BullMQ 队列与 SSE Pub/Sub",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <path
          d="M12 4L20 8L12 12L4 8L12 4Z"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        <path
          d="M4 12L12 16L20 12"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M4 16L12 20L20 16"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="8" r="1.2" fill="currentColor" />
      </svg>
    ),
  },
  {
    id: "bullmq",
    name: "BullMQ",
    tag: "ASYNC JOBS",
    layer: "BACKEND",
    role: "防重 Job Scheduler 定时调度、白名单处理器注册表、AbortSignal 超时中止与告警",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <path
          d="M13 3L5.5 13H12L11 21L18.5 11H12L13 3Z"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    id: "fumadocs",
    name: "Fumadocs",
    tag: "STATIC DOCS",
    layer: "FRONTEND",
    role: "零后端耦合静态文档引擎，内置中文全文检索、Markdown 原文与 /llms.txt AI 索引",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <path
          d="M6 4.5H15L19 8.5V19.5H6V4.5Z"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        <path
          d="M14.5 4.5V9H19M9 12.5H15.5M9 15.8H13.5"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    id: "turborepo",
    name: "Turborepo",
    tag: "MONOREPO",
    layer: "TOOLING",
    role: "pnpm workspace 任务编排、turbo prune 多阶段容器裁剪与自动化质量门禁流水线",
    icon: (
      <svg viewBox="0 0 24 24" className="size-6" fill="none" aria-hidden="true">
        <circle
          cx="12"
          cy="12"
          r="8.5"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeDasharray="4 3"
        />
        <circle cx="12" cy="12" r="4.5" stroke="currentColor" strokeWidth="1.75" />
        <circle cx="12" cy="12" r="1.5" fill="currentColor" />
      </svg>
    ),
  },
] as const satisfies readonly TechItem[];

export function TechStackShowcase() {
  const [activeId, setActiveId] = useState<string>(TECH_STACK[0].id);
  const activeItem = TECH_STACK.find((item) => item.id === activeId) ?? TECH_STACK[0];

  return (
    <div className="border-fd-border/80 bg-[#19232D] text-[#EFF2F4]">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#84929F]/20 bg-[#141D26] px-6 py-3 md:px-8">
        <div className="flex items-center gap-2.5 font-mono text-[11px]">
          <span className="size-2 rounded-full bg-[#369DAD]" aria-hidden="true" />
          <span className="font-semibold tracking-wider text-[#EFF2F4]">
            TECH_STACK // PRODUCTION TOOLCHAIN
          </span>
        </div>
        <span className="font-mono text-[11px] text-[#84929F]">
          12 CORE TECHNOLOGIES · HOVER OR CLICK TO INSPECT
        </span>
      </div>

      {/* 12-Logo Hairline Grid */}
      <div className="grid grid-cols-2 gap-px bg-[#84929F]/20 sm:grid-cols-3 lg:grid-cols-6">
        {TECH_STACK.map((item) => {
          const isActive = item.id === activeId;
          return (
            <button
              aria-label={item.name}
              key={item.id}
              type="button"
              onMouseEnter={() => setActiveId(item.id)}
              onFocus={() => setActiveId(item.id)}
              onClick={() => setActiveId(item.id)}
              onMouseMove={updateSpotlightCoords}
              className={`geek-spotlight group relative flex cursor-pointer flex-col items-start justify-between gap-3 p-4 text-left transition-colors duration-150 outline-none ${
                isActive ? "bg-[#193B59]/55" : "bg-[#19232D] hover:bg-[#193B59]/35"
              }`}
            >
              <span
                aria-hidden="true"
                className={`absolute inset-x-0 top-0 h-0.5 bg-[#369DAD] transition-transform duration-200 ${
                  isActive ? "scale-x-100" : "scale-x-0 group-hover:scale-x-100"
                }`}
              />
              <div className="flex w-full items-center justify-between">
                <span
                  className={`inline-flex size-9 items-center justify-center rounded-md border transition-all duration-200 ${
                    isActive
                      ? "border-[#369DAD]/60 bg-[#10171E] text-[#369DAD]"
                      : "border-[#84929F]/25 bg-[#141D26] text-[#EFF2F4]/85 group-hover:border-[#369DAD]/50 group-hover:text-[#369DAD]"
                  }`}
                >
                  {item.icon}
                </span>
                <span className="font-mono text-[9px] tracking-wider text-[#84929F]">
                  {item.layer}
                </span>
              </div>
              <div>
                <div className="text-xs font-semibold tracking-tight text-[#EFF2F4]">
                  {item.name}
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-[#369DAD]">{item.tag}</div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Live Inspected Tech Description Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#84929F]/20 bg-[#141D26] px-6 py-3 font-mono text-xs md:px-8">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-[#193B59] px-2 py-0.5 text-[11px] font-semibold text-[#369DAD]">
            {activeItem.name}
          </span>
          <span className="font-sans text-xs text-[#EFF2F4]/90">{activeItem.role}</span>
        </div>
        <span className="text-[10px] tracking-wider text-[#84929F]">{activeItem.tag}</span>
      </div>
    </div>
  );
}
