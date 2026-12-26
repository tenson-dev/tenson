import type { ApiComponents } from "@tenson/api-client";
import { buildTree } from "@tenson/shared";
import { type DeptTreeNode, DeptTreeSelect } from "@tenson/ui/blocks/dept-tree-select";
import { useUiLocale } from "@tenson/ui/lib/locale";
import { useMemo } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";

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
  label,
}: DepartmentFilterSidebarProps) {
  const tSystem = useTranslations("system.departments");
  const locale = useUiLocale();
  const title = label ?? tSystem("filterByDepartment");
  return (
    <aside className="space-y-2">
      <div className="text-xs font-medium text-muted-foreground">{title}</div>
      <DeptTreeSelect
        allowClear
        locale={locale}
        labels={{ treeLabel: title }}
        mode="single"
        nodes={nodes}
        onChange={onChange}
        value={value}
      />
    </aside>
  );
}
