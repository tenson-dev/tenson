import { Link } from "@tanstack/react-router";
import { HomeLayout } from "fumadocs-ui/layouts/home";
import { ArrowLeft, ArrowUpRight, BookOpen, Compass, Rocket, Terminal } from "lucide-react";

import { homeOptions } from "@/lib/layout.shared";

const SUGGESTED_LINKS = [
  {
    code: "01",
    title: "快速开始",
    description: "5 分钟完成基础设施拉起与本地启动",
    icon: Terminal,
    params: { _splat: "getting-started" },
  },
  {
    code: "02",
    title: "系统架构与 ADR",
    description: "了解 ADR-0001 ~ 0007 的核心设计权衡",
    icon: Compass,
    params: { _splat: "architecture" },
  },
  {
    code: "03",
    title: "部署与托管指南",
    description: "多阶段容器构建、迁移与 CI/CD 门禁",
    icon: Rocket,
    params: { _splat: "deployment" },
  },
] as const;

export function NotFound() {
  return (
    <HomeLayout {...homeOptions()}>
      <main className="border-fd-border/80 mx-auto flex w-full max-w-(--fd-layout-width,1400px) flex-1 flex-col justify-center border-x px-6 py-16 md:px-8">
        <div className="border-fd-border/80 bg-fd-card mx-auto w-full max-w-4xl overflow-hidden rounded-xl border shadow-sm">
          {/* Diagnostic Header */}
          <div className="flex items-center justify-between border-b border-[#84929F]/20 bg-[#19232D] px-5 py-3 font-mono text-xs text-[#EFF2F4]">
            <span className="inline-flex items-center gap-2">
              <span className="size-2 rounded-full bg-[#369DAD]" aria-hidden="true" />
              ERR_404 // ROUTE_NOT_FOUND
            </span>
            <span className="text-[#84929F]">STATUS: 404</span>
          </div>

          <div className="px-6 py-10 text-center sm:px-10">
            <h1 className="text-fd-foreground text-2xl font-bold tracking-tight sm:text-3xl">
              未找到你要访问的页面
            </h1>
            <p className="text-fd-muted-foreground mx-auto mt-3 max-w-lg text-sm leading-relaxed">
              该路由可能已被移除、重命名或暂未发布。你可以返回首页、浏览文档目录，或按{" "}
              <kbd className="border-fd-border bg-fd-muted text-fd-foreground rounded border px-1.5 py-0.5 font-mono text-xs">
                ⌘K
              </kbd>{" "}
              进行全文检索。
            </p>

            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <Link
                to="/"
                className="inline-flex items-center gap-2 rounded-md border border-[#193B59] bg-[#193B59] px-5 py-2.5 text-sm font-medium text-[#EFF2F4] transition-colors hover:border-[#369DAD] hover:bg-[#19232D] dark:border-[#369DAD] dark:bg-[#369DAD] dark:text-[#10171E]"
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
                返回首页
              </Link>
              <Link
                to="/docs/$"
                params={{ _splat: "" }}
                className="border-fd-border bg-fd-background text-fd-foreground inline-flex items-center gap-2 rounded-md border px-5 py-2.5 text-sm font-medium transition-colors hover:border-[#369DAD]"
              >
                <BookOpen className="size-4 text-[#369DAD]" aria-hidden="true" />
                浏览文档首页
              </Link>
            </div>
          </div>

          {/* Hairline Recovery Links */}
          <div className="bg-fd-border/80 border-fd-border/80 grid gap-px border-t sm:grid-cols-3">
            {SUGGESTED_LINKS.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.title}
                  to="/docs/$"
                  params={item.params}
                  className="group bg-fd-card hover:bg-fd-accent/45 p-5 text-left transition-colors"
                >
                  <div className="mb-2.5 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[#369DAD]">
                      <Icon className="size-3.5" aria-hidden="true" />
                      {item.code}
                    </span>
                    <ArrowUpRight
                      className="size-3.5 text-[#84929F] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#369DAD]"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="text-fd-foreground text-sm font-semibold transition-colors group-hover:text-[#193B59] dark:group-hover:text-[#369DAD]">
                    {item.title}
                  </div>
                  <p className="text-fd-muted-foreground mt-1 text-xs leading-relaxed">
                    {item.description}
                  </p>
                </Link>
              );
            })}
          </div>
        </div>
      </main>
    </HomeLayout>
  );
}
