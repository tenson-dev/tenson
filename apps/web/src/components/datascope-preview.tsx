import { Link } from "@tanstack/react-router";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { useState } from "react";

interface ScopeLevel {
  code: string;
  key: string;
  label: string;
  risk: string;
  summary: string;
  predicate: string;
  indexHint: string;
  coverage: number;
}

const DATA_SCOPES = [
  {
    code: "L1",
    key: "ALL",
    label: "全部数据",
    risk: "SUPER_ADMIN / GLOBAL",
    summary: "跨组织全局视图，仅授予超级管理员或审计角色，受防提权红线保护。",
    predicate: "/* buildDataScopeFilter(ALL) */  1 = 1",
    indexHint: "FULL_TENANT_ACCESS",
    coverage: 100,
  },
  {
    code: "L2",
    key: "CUSTOM",
    label: "自定义部门",
    risk: "EXPLICIT_ALLOWLIST",
    summary: "按角色绑定的显式部门集合过滤，适合跨事业部协作与专项项目组。",
    predicate: "users.dept_id = ANY(ARRAY['dept_fin', 'dept_ops']::text[])",
    indexHint: "BTREE_INDEX_SCAN (dept_id)",
    coverage: 62,
  },
  {
    code: "L3",
    key: "DEPT_AND_CHILD",
    label: "本部门及子部门",
    risk: "LTREE_SUBTREE",
    summary: "基于 PostgreSQL 原生 ltree 路径与 GiST 索引，单次查询覆盖无限级下属节点。",
    predicate: "departments.path <@ 'root.tech.platform'::ltree",
    indexHint: "GIST_INDEX_SCAN (departments.path)",
    coverage: 45,
  },
  {
    code: "L4",
    key: "DEPT_ONLY",
    label: "仅本部门",
    risk: "STRICT_UNIT",
    summary: "严格限定于当前用户所属直属部门，不向下穿透子组织。",
    predicate: "users.dept_id = $current_user_dept_id",
    indexHint: "BTREE_INDEX_SCAN (dept_id)",
    coverage: 24,
  },
  {
    code: "L5",
    key: "SELF",
    label: "仅本人",
    risk: "FAIL_CLOSED_DEFAULT",
    summary: "最小权限兜底策略：未配置或异常场景默认 Fail-Closed，仅允许访问本人记录。",
    predicate: "records.created_by = $current_user_id",
    indexHint: "BTREE_INDEX_SCAN (created_by)",
    coverage: 10,
  },
] as const satisfies readonly ScopeLevel[];

export function DataScopePreview() {
  const [selectedIndex, setSelectedIndex] = useState(2); // Default to L3 ltree showcase
  const current = DATA_SCOPES[selectedIndex] ?? DATA_SCOPES[2];

  return (
    <div className="border-fd-border/80 bg-[#19232D] text-[#EFF2F4]">
      <div className="flex flex-col justify-between gap-3 border-b border-[#84929F]/20 bg-[#141D26] px-6 py-3 md:flex-row md:items-center md:px-8">
        <div className="flex items-center gap-2.5 font-mono text-[11px]">
          <ShieldCheck className="size-4 text-[#369DAD]" aria-hidden="true" />
          <span className="font-semibold tracking-wider text-[#EFF2F4]">
            INTERACTIVE_LAB // FIVE-LEVEL DATA SCOPE
          </span>
          <span className="hidden text-[#84929F] sm:inline">· 点击切换实时预览 SQL 过滤谓词</span>
        </div>
        <Link
          to="/docs/$"
          params={{ _splat: "org-rbac-datascope" }}
          className="inline-flex items-center gap-1 font-mono text-[11px] text-[#369DAD] transition-opacity hover:opacity-80"
        >
          READ_ADR_0004
          <ArrowRight className="size-3" aria-hidden="true" />
        </Link>
      </div>

      <div className="grid gap-6 px-6 py-5 md:px-8 lg:grid-cols-12 lg:items-center">
        {/* Level Switcher */}
        <div
          role="tablist"
          aria-label="五级数据范围实时演练"
          className="flex flex-wrap gap-1.5 lg:col-span-5"
        >
          {DATA_SCOPES.map((item, index) => {
            const active = index === selectedIndex;
            return (
              <button
                key={item.code}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedIndex(index)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-all ${
                  active
                    ? "border-[#369DAD] bg-[#193B59] text-[#EFF2F4] shadow-xs shadow-[#369DAD]/25"
                    : "border-[#84929F]/25 bg-[#141D26] text-[#84929F] hover:border-[#369DAD]/50 hover:text-[#EFF2F4]"
                }`}
              >
                <span className="font-mono text-[10px] font-bold text-[#369DAD]">{item.code}</span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Live Predicate Output */}
        <div className="flex flex-col gap-2.5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
            <span className="text-[#369DAD]">
              SCOPE: {current.code}_{current.key}
            </span>
            <span className="text-[#84929F]">{current.indexHint}</span>
          </div>

          <div className="overflow-x-auto rounded-md border border-[#369DAD]/30 bg-[#10171E] px-3.5 py-2.5 font-mono text-xs text-[#EFF2F4]">
            <span className="mr-2 text-[#84929F] select-none">WHERE</span>
            <span className="text-[#369DAD]">{current.predicate}</span>
          </div>

          <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
            <p className="text-xs leading-relaxed text-[#84929F]">{current.summary}</p>
            <div className="flex shrink-0 items-center gap-2 font-mono text-[10px] text-[#84929F]">
              <span>VISIBILITY</span>
              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[#141D26]">
                <div
                  className="h-full rounded-full bg-[#369DAD] transition-all duration-300"
                  style={{ width: `${current.coverage}%` }}
                />
              </div>
              <span className="w-7 text-right text-[#EFF2F4] tabular-nums">
                {current.coverage}%
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
