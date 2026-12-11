import { Link } from "@tanstack/react-router";
import { useSearchContext } from "fumadocs-ui/contexts/search";
import {
  Activity,
  ArrowUpRight,
  Bell,
  BookOpen,
  Clock,
  Compass,
  Cpu,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Languages,
  Layers,
  LayoutGrid,
  Lock,
  Radio,
  Rocket,
  ScrollText,
  Search,
  Settings2,
  Shield,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";

import { updateSpotlightCoords } from "@/components/spotlight-card";

type DocCategory = "all" | "onboarding" | "security" | "operations" | "engineering";

interface DocItem {
  code: string;
  title: string;
  description: string;
  category: Exclude<DocCategory, "all">;
  categoryLabel: string;
  icon: typeof BookOpen;
  params: { readonly _splat: string };
}

const CATEGORIES: { id: DocCategory; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "onboarding", label: "快速上手" },
  { id: "security", label: "身份、权限与安全" },
  { id: "operations", label: "核心业务与运维" },
  { id: "engineering", label: "工程规范与部署" },
];

const QUICK_DOCS: readonly DocItem[] = [
  {
    code: "01",
    title: "项目概览",
    description: "核心定位、技术选型、Monorepo 结构与单租户优先演进路线。",
    category: "onboarding",
    categoryLabel: "快速上手",
    icon: Compass,
    params: { _splat: "" },
  },
  {
    code: "02",
    title: "快速开始",
    description: "5 分钟完成 Docker 基础设施、数据库迁移、默认种子用户与本地启动。",
    category: "onboarding",
    categoryLabel: "快速上手",
    icon: Terminal,
    params: { _splat: "getting-started" },
  },
  {
    code: "03",
    title: "系统架构与 ADR",
    description: "完整梳理 ADR-0001 至 ADR-0007 的关键架构权衡与边界约束。",
    category: "onboarding",
    categoryLabel: "快速上手",
    icon: Layers,
    params: { _splat: "architecture" },
  },
  {
    code: "04",
    title: "认证与会话治理",
    description: "纯 Cookie 会话、登录限流、人机验证与模拟登录（Impersonation）设计。",
    category: "security",
    categoryLabel: "身份、权限与安全",
    icon: KeyRound,
    params: { _splat: "auth-and-sessions" },
  },
  {
    code: "05",
    title: "组织树与 RBAC",
    description: "ltree 组织树、五级 Data Scope、批量校验优化、权限快照失效与防提权规则。",
    category: "security",
    categoryLabel: "身份、权限与安全",
    icon: Shield,
    params: { _splat: "org-rbac-datascope" },
  },
  {
    code: "06",
    title: "审计日志与字段加密",
    description: "双层 Audit Log 与 microdiff 差异抽屉、模拟登录溯源、AES-256-GCM 密钥环与盲索引。",
    category: "security",
    categoryLabel: "身份、权限与安全",
    icon: ScrollText,
    params: { _splat: "audit-and-crypto" },
  },
  {
    code: "07",
    title: "接口安全、限流与幂等",
    description: "路径级 CSP、Hono 内置中间件、Redis 分级限流与 Idempotency-Key 并发防重。",
    category: "security",
    categoryLabel: "身份、权限与安全",
    icon: Lock,
    params: { _splat: "api-security" },
  },
  {
    code: "08",
    title: "数据字典与系统参数",
    description: "Redis 按键缓存与精准失效、内置参数行锁保护及 fail-open 自动降级读取。",
    category: "operations",
    categoryLabel: "核心业务与运维",
    icon: Settings2,
    params: { _splat: "dicts-and-configs" },
  },
  {
    code: "09",
    title: "通知公告与富文本",
    description: "PostgreSQL jsonb、严格 AST 白名单、默认零媒体扩展编辑器与幂等收件箱。",
    category: "operations",
    categoryLabel: "核心业务与运维",
    icon: Bell,
    params: { _splat: "notices-and-richtext" },
  },
  {
    code: "10",
    title: "实时推送（SSE）",
    description:
      "多副本 Redis Pub/Sub SSE 总线、断连泄漏防护、@microsoft/fetch-event-source 与无缓冲穿透。",
    category: "operations",
    categoryLabel: "核心业务与运维",
    icon: Radio,
    params: { _splat: "realtime-sse" },
  },
  {
    code: "11",
    title: "系统与缓存监控",
    description: "在线会话强退、非阻塞 SCAN/UNLINK 缓存治理、静态主机遥测缓存与 ECharts 面板。",
    category: "operations",
    categoryLabel: "核心业务与运维",
    icon: Cpu,
    params: { _splat: "system-monitor" },
  },
  {
    code: "12",
    title: "定时任务与 BullMQ",
    description:
      "BullMQ Job Scheduler 防重调度、白名单处理器注册表、AbortSignal 超时中止与邮件告警。",
    category: "operations",
    categoryLabel: "核心业务与运维",
    icon: Clock,
    params: { _splat: "async-jobs-and-scheduler" },
  },
  {
    code: "13",
    title: "对象存储与 Excel IO",
    description:
      "S3 批量删错拦截与孤儿补偿、流式导出 OWASP 公式中和、fflate Zip Bomb 防护与五阶段导入。",
    category: "operations",
    categoryLabel: "核心业务与运维",
    icon: FileSpreadsheet,
    params: { _splat: "storage-and-excel-io" },
  },
  {
    code: "14",
    title: "前端工程与共享组件",
    description:
      "TanStack Form + Zod 单栈、部分受控 DataTable、mergePartClassName 与 SSR 水合防护。",
    category: "engineering",
    categoryLabel: "工程规范与部署",
    icon: LayoutGrid,
    params: { _splat: "frontend-and-ui" },
  },
  {
    code: "15",
    title: "国际化与时区",
    description:
      "use-intl 全栈三语词条、Locale / Time Zone 偏好解析、动态实体翻译与 ICU 静态门禁。",
    category: "engineering",
    categoryLabel: "工程规范与部署",
    icon: Languages,
    params: { _splat: "i18n-and-timezone" },
  },
  {
    code: "16",
    title: "API 契约、术语与门禁",
    description: "OpenAPI 3.1 静态生成管线、Scalar /reference 入口、领域术语与自动化质量门禁。",
    category: "engineering",
    categoryLabel: "工程规范与部署",
    icon: FileText,
    params: { _splat: "api-and-conventions" },
  },
  {
    code: "17",
    title: "可观测性与异常告警",
    description: "Pino 脱敏结构化日志、OpenTelemetry 慢 SQL 与全链路追踪、Sentry SourceMap 闭环。",
    category: "engineering",
    categoryLabel: "工程规范与部署",
    icon: Activity,
    params: { _splat: "observability" },
  },
  {
    code: "18",
    title: "代码生成脚手架",
    description: "Plop CLI 一键生成合规垂直切片模块，支持 Drizzle 表推导与开箱编译回归验证。",
    category: "engineering",
    categoryLabel: "工程规范与部署",
    icon: Wrench,
    params: { _splat: "scaffolding" },
  },
  {
    code: "19",
    title: "部署与托管指南",
    description: "turbo prune 多阶段容器、发版前独立迁移、优雅停机、PgBouncer 扩容与 CI/CD 门禁。",
    category: "engineering",
    categoryLabel: "工程规范与部署",
    icon: Rocket,
    params: { _splat: "deployment" },
  },
];

export function DocsDirectory() {
  const [activeCategory, setActiveCategory] = useState<DocCategory>("all");
  const [keyword, setKeyword] = useState("");
  const { setOpenSearch } = useSearchContext();

  const categoryCounts = useMemo(() => {
    const counts: Record<DocCategory, number> = {
      all: QUICK_DOCS.length,
      onboarding: 0,
      security: 0,
      operations: 0,
      engineering: 0,
    };
    for (const doc of QUICK_DOCS) {
      counts[doc.category] += 1;
    }
    return counts;
  }, []);

  const filteredDocs = useMemo(() => {
    const normalized = keyword.trim().toLowerCase();
    return QUICK_DOCS.filter((doc) => {
      if (activeCategory !== "all" && doc.category !== activeCategory) {
        return false;
      }
      if (!normalized) return true;
      return (
        doc.title.toLowerCase().includes(normalized) ||
        doc.description.toLowerCase().includes(normalized) ||
        doc.categoryLabel.toLowerCase().includes(normalized) ||
        doc.code.includes(normalized)
      );
    });
  }, [activeCategory, keyword]);

  return (
    <section className="border-fd-border/80 mx-auto w-full max-w-(--fd-layout-width,1400px) border-x">
      {/* Header Row */}
      <div className="border-fd-border/80 flex flex-col justify-between gap-4 border-b px-6 py-10 md:flex-row md:items-end md:px-8">
        <div>
          <p className="mb-2 font-mono text-[11px] font-semibold tracking-widest text-[#369DAD] uppercase">
            [ 03 / DOCUMENTATION INDEX ]
          </p>
          <h2 className="text-fd-foreground text-2xl font-bold tracking-tight sm:text-3xl">
            全栈文档索引
          </h2>
          <p className="text-fd-muted-foreground mt-1.5 text-sm leading-relaxed">
            按模块检索 18 篇核心实践文档，或按{" "}
            <button
              type="button"
              onClick={() => setOpenSearch(true)}
              className="border-fd-border bg-fd-card text-fd-foreground mx-0.5 inline-flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-xs transition-colors hover:border-[#369DAD]"
            >
              ⌘K
            </button>{" "}
            开启离线中文全文检索与单页 Markdown 复制。
          </p>
        </div>

        {/* AI Machine-Readable Index */}
        <div className="inline-flex flex-wrap items-center gap-2.5 rounded-md border border-[#84929F]/30 bg-[#19232D] px-3.5 py-2 font-mono text-[11px] text-[#84929F]">
          <span className="inline-flex items-center gap-1.5 text-[#EFF2F4]">
            <span className="size-1.5 rounded-full bg-[#369DAD]" aria-hidden="true" />
            AI_FEED
          </span>
          <span className="text-[#84929F]/40" aria-hidden="true">
            |
          </span>
          <a href="/llms.txt" className="text-[#EFF2F4] transition-colors hover:text-[#369DAD]">
            /llms.txt
          </a>
          <span className="text-[#84929F]/40" aria-hidden="true">
            ·
          </span>
          <a
            href="/llms-full.txt"
            className="text-[#EFF2F4] transition-colors hover:text-[#369DAD]"
          >
            /llms-full.txt
          </a>
          <span className="text-[#84929F]/40" aria-hidden="true">
            ·
          </span>
          <a href="/docs.md" className="text-[#EFF2F4] transition-colors hover:text-[#369DAD]">
            /docs.md
          </a>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-fd-muted/35 border-fd-border/80 flex flex-col justify-between gap-3 border-b px-6 py-3.5 lg:flex-row lg:items-center lg:px-8">
        <div
          role="tablist"
          aria-label="文档分类筛选"
          className="flex flex-wrap items-center gap-1.5"
        >
          {CATEGORIES.map((category) => {
            const active = activeCategory === category.id;
            return (
              <button
                key={category.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveCategory(category.id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-all ${
                  active
                    ? "border-[#193B59] bg-[#193B59] text-[#EFF2F4] dark:border-[#369DAD] dark:bg-[#369DAD] dark:text-[#10171E]"
                    : "border-fd-border bg-fd-card text-fd-muted-foreground hover:text-fd-foreground hover:border-[#369DAD]/60"
                }`}
              >
                <span>{category.label}</span>
                <span
                  className={`font-mono text-[10px] tabular-nums ${
                    active ? "opacity-85" : "text-[#84929F]"
                  }`}
                >
                  [{String(categoryCounts[category.id]).padStart(2, "0")}]
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full lg:w-64">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-[#84929F]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="filter:// 标题或关键词..."
            aria-label="快速筛选文档目录"
            className="border-fd-border bg-fd-card text-fd-foreground w-full rounded-md border py-1.5 pr-8 pl-9 font-mono text-xs transition-colors outline-none placeholder:text-[#84929F] focus:border-[#369DAD] focus:ring-2 focus:ring-[#369DAD]/20"
          />
          {keyword && (
            <button
              type="button"
              onClick={() => setKeyword("")}
              aria-label="清除筛选关键词"
              className="text-fd-muted-foreground hover:text-fd-foreground absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-0.5"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Hairline Bento Directory Grid */}
      {filteredDocs.length > 0 ? (
        <div className="bg-fd-border/80 grid gap-px sm:grid-cols-2 lg:grid-cols-3">
          {filteredDocs.map((doc) => {
            const Icon = doc.icon;
            return (
              <Link
                key={doc.title}
                to="/docs/$"
                params={doc.params}
                onMouseMove={updateSpotlightCoords}
                className="geek-spotlight group bg-fd-card hover:bg-fd-accent/45 relative flex flex-col justify-between p-5 transition-colors duration-150"
              >
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 top-0 h-0.5 origin-left scale-x-0 bg-[#369DAD] transition-transform duration-200 group-hover:scale-x-100"
                />
                <div>
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-2">
                      <span className="font-mono text-[11px] font-semibold text-[#369DAD] tabular-nums">
                        {doc.code}
                      </span>
                      <span className="text-fd-border" aria-hidden="true">
                        /
                      </span>
                      <span className="text-fd-muted-foreground inline-flex items-center gap-1 text-[11px]">
                        <Icon className="size-3 text-[#84929F]" aria-hidden="true" />
                        {doc.categoryLabel}
                      </span>
                    </div>
                    <ArrowUpRight
                      className="size-4 shrink-0 text-[#84929F] transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#369DAD]"
                      aria-hidden="true"
                    />
                  </div>
                  <h3 className="text-fd-foreground text-[15px] font-semibold tracking-tight transition-colors group-hover:text-[#193B59] dark:group-hover:text-[#369DAD]">
                    {doc.title}
                  </h3>
                  <p className="text-fd-muted-foreground mt-1.5 text-xs leading-relaxed">
                    {doc.description}
                  </p>
                </div>
              </Link>
            );
          })}
        </div>
      ) : (
        <div className="bg-fd-card flex flex-col items-center justify-center px-6 py-14 text-center">
          <BookOpen className="mb-3 size-7 text-[#84929F]" aria-hidden="true" />
          <p className="text-fd-foreground font-mono text-sm font-medium">
            NO_MATCH // 未找到“{keyword}”相关文档
          </p>
          <p className="text-fd-muted-foreground mt-1 text-xs">
            可重置当前筛选，或使用 ⌘K 全文检索匹配正文与代码片段。
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveCategory("all");
                setKeyword("");
              }}
              className="border-fd-border bg-fd-background text-fd-foreground cursor-pointer rounded-md border px-3.5 py-1.5 font-mono text-xs font-medium transition-colors hover:border-[#369DAD]"
            >
              RESET
            </button>
            <button
              type="button"
              onClick={() => setOpenSearch(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#193B59] px-3.5 py-1.5 font-mono text-xs font-medium text-[#EFF2F4] transition-colors hover:bg-[#369DAD] hover:text-[#10171E]"
            >
              <Search className="size-3.5" aria-hidden="true" />
              FULL_TEXT_SEARCH
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
