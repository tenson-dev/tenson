import { cn } from "cn";
import * as React from "react";

import { Checkbox } from "../components/checkbox";
import { Input } from "../components/input";
import { ScrollArea } from "../components/scroll-area";
import { type UiLabelProps, useUiLabels } from "../lib/labels";

export interface DeptTreeNode {
  id: number;
  parentId: number | null;
  name: string;
  status?: "active" | "disabled";
  children?: DeptTreeNode[];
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

interface SingleDeptTreeSelectProps extends UiLabelProps<"departmentTree"> {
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

interface MultiDeptTreeSelectProps extends UiLabelProps<"departmentTree"> {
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
  const { nodes, disabledIds, searchable = true, placeholder, locale, labels, className } = props;
  const text = useUiLabels("departmentTree", { locale, labels });
  const searchPlaceholder = placeholder ?? text.search;
  const instanceId = React.useId();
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

      const checkboxId = `${instanceId}-dept-${node.id}`;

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
                aria-label={isCollapsed ? text.expand : text.collapse}
                aria-expanded={!isCollapsed}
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
              <div className="flex flex-1 items-center gap-2">
                <Checkbox
                  checked={isSelected}
                  disabled={isDisabled}
                  id={checkboxId}
                  onCheckedChange={handleSelect}
                />
                <label
                  className={cn(
                    "flex flex-1 items-center gap-1.5 truncate",
                    isDisabled ? "cursor-not-allowed" : "cursor-pointer",
                  )}
                  htmlFor={checkboxId}
                >
                  <span className="truncate">{node.name}</span>
                  {node.status === "disabled" ? (
                    <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">
                      {text.disabled}
                    </span>
                  ) : null}
                </label>
              </div>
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
                    {text.disabled}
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
        <Input
          aria-label={searchPlaceholder}
          className="mb-2 h-8 rounded-md px-2.5 text-xs md:text-xs"
          onChange={(event) => setKeyword(event.target.value)}
          placeholder={searchPlaceholder}
          type="search"
          value={keyword}
        />
      ) : null}

      <ScrollArea className="max-h-64">
        <div className="space-y-0.5 pe-2">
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
              {text.all}
            </button>
          ) : null}

          {filteredNodes.length > 0 ? (
            renderNodes(filteredNodes, 0)
          ) : (
            <div className="px-2 py-4 text-center text-xs text-muted-foreground">{text.empty}</div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
