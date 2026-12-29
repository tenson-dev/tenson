"use client";

import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import * as React from "react";

import { Button } from "../components/button";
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

interface VisibleTreeNode {
  node: DeptTreeNode;
  depth: number;
  parentId: number | null;
  hasChildren: boolean;
  isCollapsed: boolean;
  isDisabled: boolean;
}

function flattenVisibleTree(
  nodes: readonly DeptTreeNode[],
  collapsedIds: ReadonlySet<number>,
  keyword: string,
  disabledIds: ReadonlySet<number> | undefined,
  depth = 0,
  parentId: number | null = null,
): VisibleTreeNode[] {
  const result: VisibleTreeNode[] = [];
  const forceExpanded = keyword.trim().length > 0;
  for (const node of nodes) {
    const hasChildren = Boolean(node.children && node.children.length > 0);
    const isCollapsed = hasChildren && collapsedIds.has(node.id) && !forceExpanded;
    const isDisabled = Boolean(disabledIds?.has(node.id));
    result.push({ node, depth, parentId, hasChildren, isCollapsed, isDisabled });
    if (hasChildren && !isCollapsed) {
      result.push(
        ...flattenVisibleTree(
          node.children!,
          collapsedIds,
          keyword,
          disabledIds,
          depth + 1,
          node.id,
        ),
      );
    }
  }
  return result;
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

export type DeptTreeSelectProps = (SingleDeptTreeSelectProps | MultiDeptTreeSelectProps) &
  Pick<React.ComponentProps<"div">, "id" | "aria-labelledby" | "aria-describedby" | "aria-invalid">;

export function DeptTreeSelect(props: DeptTreeSelectProps) {
  const { nodes, disabledIds, searchable = true, placeholder, locale, labels, className } = props;
  const text = useUiLabels("departmentTree", { locale, labels });
  const searchPlaceholder = placeholder ?? text.search;
  const instanceId = React.useId();
  const [keyword, setKeyword] = React.useState("");
  const [collapsedIds, setCollapsedIds] = React.useState<Set<number>>(() => new Set());
  const itemRefs = React.useRef(new Map<number, HTMLDivElement>());

  const filteredNodes = React.useMemo(() => filterTreeByKeyword(nodes, keyword), [nodes, keyword]);
  const visibleNodes = React.useMemo(
    () => flattenVisibleTree(filteredNodes, collapsedIds, keyword, disabledIds),
    [filteredNodes, collapsedIds, keyword, disabledIds],
  );

  const selectedAnchorId =
    props.mode === "multiple" ? (props.value[0] ?? null) : (props.value ?? null);
  const [focusedId, setFocusedId] = React.useState<number | null>(selectedAnchorId);

  const activeFocusedId = React.useMemo(() => {
    if (focusedId !== null && visibleNodes.some((entry) => entry.node.id === focusedId)) {
      return focusedId;
    }
    if (
      selectedAnchorId !== null &&
      visibleNodes.some((entry) => entry.node.id === selectedAnchorId)
    ) {
      return selectedAnchorId;
    }
    return visibleNodes[0]?.node.id ?? null;
  }, [focusedId, selectedAnchorId, visibleNodes]);

  const focusNodeById = (id: number) => {
    setFocusedId(id);
    const target = itemRefs.current.get(id);
    target?.focus();
  };

  const setCollapsed = (id: number, collapsed: boolean) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (collapsed) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const toggleCollapse = (id: number) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectNode = (nodeId: number, isDisabled: boolean) => {
    if (isDisabled) return;
    if (props.mode === "multiple") {
      const isSelected = props.value.includes(nodeId);
      const next = isSelected
        ? props.value.filter((id) => id !== nodeId)
        : [...props.value, nodeId];
      props.onChange(next);
    } else {
      const isSelected = props.value === nodeId;
      props.onChange(isSelected && props.allowClear ? null : nodeId);
    }
  };

  const handleTreeItemKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>,
    entry: VisibleTreeNode,
  ) => {
    if (event.target !== event.currentTarget) return;
    const currentIndex = visibleNodes.findIndex((item) => item.node.id === entry.node.id);
    if (currentIndex === -1) return;

    const isRtl =
      typeof window !== "undefined" &&
      window.getComputedStyle(event.currentTarget).direction === "rtl";
    const expandKey = isRtl ? "ArrowLeft" : "ArrowRight";
    const collapseKey = isRtl ? "ArrowRight" : "ArrowLeft";

    switch (event.key) {
      case "ArrowDown": {
        event.preventDefault();
        const next = visibleNodes[currentIndex + 1];
        if (next) focusNodeById(next.node.id);
        return;
      }
      case "ArrowUp": {
        event.preventDefault();
        const prev = visibleNodes[currentIndex - 1];
        if (prev) focusNodeById(prev.node.id);
        return;
      }
      case "Home": {
        event.preventDefault();
        const first = visibleNodes[0];
        if (first) focusNodeById(first.node.id);
        return;
      }
      case "End": {
        event.preventDefault();
        const last = visibleNodes.at(-1);
        if (last) focusNodeById(last.node.id);
        return;
      }
      case expandKey: {
        if (!entry.hasChildren) return;
        event.preventDefault();
        if (entry.isCollapsed) {
          setCollapsed(entry.node.id, false);
        } else {
          const firstChild = entry.node.children?.[0];
          if (firstChild) focusNodeById(firstChild.id);
        }
        return;
      }
      case collapseKey: {
        event.preventDefault();
        if (entry.hasChildren && !entry.isCollapsed) {
          setCollapsed(entry.node.id, true);
        } else if (entry.parentId !== null) {
          focusNodeById(entry.parentId);
        }
        return;
      }
      case "Enter":
      case " ": {
        event.preventDefault();
        selectNode(entry.node.id, entry.isDisabled);
        return;
      }
      default:
        return;
    }
  };

  const entryMap = React.useMemo(
    () => new Map(visibleNodes.map((entry) => [entry.node.id, entry])),
    [visibleNodes],
  );

  const renderNodes = (list: readonly DeptTreeNode[], depth: number): React.ReactNode =>
    list.map((node, index) => {
      const hasChildren = Boolean(node.children && node.children.length > 0);
      const isCollapsed = collapsedIds.has(node.id) && keyword.trim().length === 0;
      const isDisabled = Boolean(disabledIds?.has(node.id));
      const isSelected =
        props.mode === "multiple" ? props.value.includes(node.id) : props.value === node.id;
      const isFocused = activeFocusedId === node.id;
      const checkboxId = `${instanceId}-dept-${node.id}`;
      const labelId = `${instanceId}-label-${node.id}`;
      const statusId = node.status === "disabled" ? `${labelId}-status` : undefined;
      // 同名节点可能在搜索或折叠时暂时消失，操作名称始终绑定节点本身。
      const identifier = `(#${node.id})`;
      const nodeLabel = `${node.name} ${identifier}`;
      const selectLabel = text.select(statusId ? `${nodeLabel} ${text.disabled}` : nodeLabel);
      const label = (
        <>
          <span className="truncate" id={labelId}>
            {node.name}
            <span className="sr-only"> {identifier}</span>
          </span>
          {statusId ? (
            <span id={statusId} className="rounded bg-muted px-1 text-[10px] text-muted-foreground">
              {text.disabled}
            </span>
          ) : null}
        </>
      );
      const entry = entryMap.get(node.id);

      return (
        <div
          aria-disabled={isDisabled || undefined}
          aria-expanded={hasChildren ? !isCollapsed : undefined}
          aria-labelledby={statusId ? `${labelId} ${statusId}` : labelId}
          aria-level={depth + 1}
          aria-posinset={index + 1}
          aria-setsize={list.length}
          aria-selected={isSelected}
          className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          key={node.id}
          onFocus={(event) => {
            if (event.target === event.currentTarget) {
              setFocusedId(node.id);
            }
          }}
          onKeyDown={(event) => {
            if (entry) handleTreeItemKeyDown(event, entry);
          }}
          ref={(el) => {
            if (el) itemRefs.current.set(node.id, el);
            else itemRefs.current.delete(node.id);
          }}
          role="treeitem"
          tabIndex={isFocused ? 0 : -1}
        >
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
            style={{ paddingInlineStart: `${depth * 16 + 8}px` }}
          >
            {hasChildren ? (
              <Button
                size={null}
                variant={null}
                aria-expanded={!isCollapsed}
                aria-label={`${isCollapsed ? text.expand : text.collapse} ${nodeLabel}`}
                className="flex size-4 items-center justify-center rounded border-0 text-xs text-muted-foreground transition-none hover:bg-muted-foreground/15 active:not-aria-[haspopup]:translate-y-0"
                onClick={(event) => {
                  event.stopPropagation();
                  toggleCollapse(node.id);
                }}
                tabIndex={-1}
                type="button"
              >
                <HugeiconsIcon
                  aria-hidden
                  className={cn(
                    "size-3.5 transition-transform",
                    isCollapsed ? "rtl:rotate-180" : "rotate-90",
                  )}
                  icon={ArrowRight01Icon}
                  strokeWidth={1.8}
                />
              </Button>
            ) : (
              <span className="inline-block size-4 shrink-0" />
            )}

            {props.mode === "multiple" ? (
              <div className="flex flex-1 items-center gap-2">
                <Checkbox
                  aria-label={selectLabel}
                  checked={isSelected}
                  disabled={isDisabled}
                  id={checkboxId}
                  onCheckedChange={() => selectNode(node.id, isDisabled)}
                  tabIndex={-1}
                />
                <label
                  className={cn(
                    "flex flex-1 items-center gap-1.5 truncate text-start",
                    isDisabled ? "cursor-not-allowed" : "cursor-pointer",
                  )}
                  htmlFor={checkboxId}
                >
                  {label}
                </label>
              </div>
            ) : (
              <Button
                size={null}
                variant={null}
                className={cn(
                  "flex min-w-0 flex-1 items-center justify-start gap-1.5 rounded-none border-0 text-start transition-none active:not-aria-[haspopup]:translate-y-0 disabled:opacity-100",
                  isSelected ? "font-medium" : "font-normal",
                )}
                aria-label={selectLabel}
                disabled={isDisabled}
                onClick={() => selectNode(node.id, isDisabled)}
                tabIndex={-1}
                type="button"
              >
                {label}
              </Button>
            )}
          </div>
          {hasChildren && !isCollapsed ? (
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- WAI-ARIA tree requires role="group" for nested treeitems
            <div role="group">{renderNodes(node.children!, depth + 1)}</div>
          ) : null}
        </div>
      );
    });

  return (
    <div className={cn("rounded-lg border bg-background p-2", className)}>
      {searchable ? (
        <Input
          aria-label={searchPlaceholder}
          className="mb-2 h-8 rounded-md px-2.5 text-xs md:text-xs"
          onValueChange={setKeyword}
          placeholder={searchPlaceholder}
          type="search"
          value={keyword}
        />
      ) : null}

      <ScrollArea className="max-h-64">
        <div className="space-y-0.5 pe-2">
          {props.mode !== "multiple" && props.allowClear ? (
            <Button
              size={null}
              variant={null}
              className={cn(
                "flex w-full items-center justify-start rounded-md border-0 px-2 py-1.5 text-start text-xs font-normal transition-colors hover:bg-muted active:not-aria-[haspopup]:translate-y-0",
                props.value === null
                  ? "bg-primary/10 font-medium text-primary"
                  : "text-muted-foreground",
              )}
              onClick={() => props.onChange(null)}
              type="button"
            >
              {text.all}
            </Button>
          ) : null}

          {filteredNodes.length > 0 ? (
            <div
              aria-describedby={props["aria-describedby"]}
              aria-invalid={props["aria-invalid"]}
              aria-label={props["aria-labelledby"] ? undefined : text.treeLabel}
              aria-labelledby={props["aria-labelledby"]}
              id={props.id}
              aria-multiselectable={props.mode === "multiple" || undefined}
              className="space-y-0.5"
              role="tree"
            >
              {renderNodes(filteredNodes, 0)}
            </div>
          ) : (
            <div className="px-2 py-4 text-center text-xs text-muted-foreground">{text.empty}</div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
