import type { ApiComponents } from "@workspace/api-client";
import { buildTree } from "@workspace/shared";
import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/blocks/dept-tree-select";
import { useUiLocale } from "@workspace/ui/lib/locale";
import { useMemo } from "react";

import { $api } from "../lib/api";

type DepartmentItem = ApiComponents["schemas"]["DepartmentItem"];

const EMPTY_DEPARTMENTS: DepartmentItem[] = [];

/**
 * Loads the flat Department list and derives a memoized tree for selectors and sidebars.
 */
export function useDepartmentTree() {
  const query = $api.useQuery("get", "/api/departments");
  const departments = query.data?.items ?? EMPTY_DEPARTMENTS;
  const tree = useMemo(() => buildTree(departments), [departments]);
  return {
    departments,
    tree,
    query,
  };
}

export interface DepartmentFilterSidebarProps {
  nodes: readonly DeptTreeNode[];
  value: number | null;
  onChange: (deptId: number | null) => void;
  label?: string;
}

export function DepartmentFilterSidebar({
  nodes,
  value,
  onChange,
  label = "按组织部门筛选（含子部门）",
}: DepartmentFilterSidebarProps) {
  const locale = useUiLocale();
  return (
    <aside className="space-y-2">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <DeptTreeSelect
        allowClear
        locale={locale}
        mode="single"
        nodes={nodes}
        onChange={onChange}
        value={value}
      />
    </aside>
  );
}
