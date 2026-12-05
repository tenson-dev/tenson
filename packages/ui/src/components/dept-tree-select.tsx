import { cn } from "cn";
import * as React from "react";

export interface DeptTreeNode {
  id: number;
  parentId: number | null;
  name: string;
  status?: "active" | "disabled";
  children?: DeptTreeNode[];
}

export function buildDeptTree(flat: readonly DeptTreeNode[]): DeptTreeNode[] {
  const byId = new Map<number, DeptTreeNode>();
  const roots: DeptTreeNode[] = [];

  for (const item of flat) {
    byId.set(item.id, { ...item, children: [] });
  }

  for (const item of flat) {
    const node = byId.get(item.id)!;
    if (item.parentId !== null && byId.has(item.parentId)) {
      byId.get(item.parentId)!.children!.push(node);
    } else {
      roots.push(node);
    }
  }

  return roots;
}

function filterTreeByKeyword(nodes: readonly DeptTreeNode[], keyword: string): DeptTreeNode[] {
  const trimmed = keyword.trim().toLowerCase();
  if (!trimmed) return [...nodes];

  const results: DeptTreeNode[] = [];
  for (const node of nodes) {
    const filteredChildren = node.children ? filterTreeByKeyword(node.children, trimmed) : [];
    const matchesSelf = node.name.toLowerCase().includes(trimmed);
    if (matchesSelf || filteredChildren.length > 0) {
      results.push({ ...node, children: filteredChildren });
    }
  }
  return results;
}

interface SingleDeptTreeSelectProps {
  mode?: "single";
  nodes: readonly DeptTreeNode[];
  value: number | null;
  onChange: (value: number | null) => void;
  disabledIds?: ReadonlySet<number>;
  allowClear?: boolean;
  searchable?: boolean;
  placeholder?: string;
  className?: string;
}

interface MultiDeptTreeSelectProps {
  mode: "multiple";
  nodes: readonly DeptTreeNode[];
  value: number[];
  onChange: (value: number[]) => void;
  disabledIds?: ReadonlySet<number>;
  searchable?: boolean;
  placeholder?: string;
  className?: string;
}

export type DeptTreeSelectProps = SingleDeptTreeSelectProps | MultiDeptTreeSelectProps;

export function DeptTreeSelect(props: DeptTreeSelectProps) {
  const {
    nodes,
    disabledIds,
    searchable = true,
    placeholder = "搜索部门名称...",
    className,
  } = props;
  const [keyword, setKeyword] = React.useState("");
  const [collapsedIds, setCollapsedIds] = React.useState<Set<number>>(() => new Set());

  const filteredNodes = React.useMemo(() => filterTreeByKeyword(nodes, keyword), [nodes, keyword]);

  const toggleCollapse = (id: number) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const renderNodes = (list: readonly DeptTreeNode[], depth: number): React.ReactNode =>
    list.map((node) => {
      const hasChildren = Boolean(node.children && node.children.length > 0);
      const isCollapsed = collapsedIds.has(node.id) && keyword.trim().length === 0;
      const isDisabled = Boolean(disabledIds?.has(node.id));
      const isSelected =
        props.mode === "multiple" ? props.value.includes(node.id) : props.value === node.id;

      const handleSelect = () => {
        if (isDisabled) return;
        if (props.mode === "multiple") {
          const next = isSelected
            ? props.value.filter((id) => id !== node.id)
            : [...props.value, node.id];
          props.onChange(next);
        } else {
          props.onChange(isSelected && props.allowClear ? null : node.id);
        }
      };

      return (
        <div key={node.id}>
          <div
            className={cn(
              "flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm transition-colors",
              isDisabled
                ? "cursor-not-allowed text-muted-foreground/60"
                : "cursor-pointer hover:bg-muted",
              isSelected && props.mode !== "multiple"
                ? "bg-primary/10 font-medium text-primary"
                : "",
            )}
            style={{ paddingLeft: `${depth * 16 + 8}px` }}
          >
            {hasChildren ? (
              <button
                aria-label={isCollapsed ? "展开子部门" : "折叠子部门"}
                className="flex size-4 items-center justify-center rounded text-xs text-muted-foreground hover:bg-muted-foreground/15"
                onClick={(event) => {
                  event.stopPropagation();
                  toggleCollapse(node.id);
                }}
                type="button"
              >
                {isCollapsed ? "▸" : "▾"}
              </button>
            ) : (
              <span className="inline-block size-4 shrink-0" />
            )}

            {props.mode === "multiple" ? (
              <label className="flex flex-1 cursor-pointer items-center gap-2">
                <input
                  checked={isSelected}
                  className="size-3.5 accent-primary"
                  disabled={isDisabled}
                  onChange={handleSelect}
                  type="checkbox"
                />
                <span className="truncate">{node.name}</span>
                {node.status === "disabled" ? (
                  <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">
                    停用
                  </span>
                ) : null}
              </label>
            ) : (
              <button
                className="flex flex-1 items-center gap-1.5 text-left"
                disabled={isDisabled}
                onClick={handleSelect}
                type="button"
              >
                <span className="truncate">{node.name}</span>
                {node.status === "disabled" ? (
                  <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">
                    停用
                  </span>
                ) : null}
              </button>
            )}
          </div>
          {hasChildren && !isCollapsed ? renderNodes(node.children!, depth + 1) : null}
        </div>
      );
    });

  return (
    <div className={cn("rounded-lg border bg-background p-2", className)}>
      {searchable ? (
        <input
          className="mb-2 flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          onChange={(event) => setKeyword(event.target.value)}
          placeholder={placeholder}
          type="search"
          value={keyword}
        />
      ) : null}

      <div className="max-h-64 space-y-0.5 overflow-y-auto">
        {props.mode !== "multiple" && props.allowClear ? (
          <button
            className={cn(
              "flex w-full items-center rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted",
              props.value === null
                ? "bg-primary/10 font-medium text-primary"
                : "text-muted-foreground",
            )}
            onClick={() => props.onChange(null)}
            type="button"
          >
            全部部门
          </button>
        ) : null}

        {filteredNodes.length > 0 ? (
          renderNodes(filteredNodes, 0)
        ) : (
          <div className="px-2 py-4 text-center text-xs text-muted-foreground">未找到匹配部门</div>
        )}
      </div>
    </div>
  );
}
