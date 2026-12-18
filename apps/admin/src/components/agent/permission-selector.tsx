import type { ApiComponents } from "@workspace/api-client";
import { buildTree, type PermissionCode, type TreeNode } from "@workspace/shared";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { Input } from "@workspace/ui/components/input";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { cn } from "@workspace/ui/lib/utils";
import { useId, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useAuthz } from "../../lib/authz";

export type PermissionCatalogItem = ApiComponents["schemas"]["PermissionCatalogItem"];
export type PermissionTreeNode = TreeNode<PermissionCatalogItem>;

const EMPTY_PERMISSIONS: PermissionCatalogItem[] = [];

export function getPermissionLabel(
  tPermissions: ReturnType<typeof useTranslations<"permissions">>,
  code: string,
): string {
  try {
    return tPermissions(code as PermissionCode);
  } catch {
    return code;
  }
}

export interface PermissionSelectorProps {
  /** Selected Permission codes. */
  value: readonly string[];
  /** Called with the updated Permission code list whenever selection changes. */
  onChange: (next: string[]) => void;
  /** Optional externally-fetched permission catalog; when omitted, queries `/api/permissions`. */
  permissions?: readonly PermissionCatalogItem[];
  /** Disables toggling permissions outside the acting User's Authorization Snapshot. Defaults to `true`. */
  restrictToGrantable?: boolean;
  /** Optional prefix for checkbox IDs so multiple selectors on one page never collide. */
  idPrefix?: string;
  /** Search input placeholder override. */
  searchPlaceholder?: string;
  /** Search input accessible label override. */
  searchAriaLabel?: string;
  /** ScrollArea height constraint class. Defaults to `max-h-60`. */
  maxHeightClassName?: string;
  /** Optional invalid state forwarded from bound form controls. */
  invalid?: boolean;
  /** Optional aria-describedby forwarded from bound form controls. */
  ariaDescribedBy?: string;
  /** Optional aria-labelledby forwarded from bound form controls. */
  ariaLabelledBy?: string;
  /** Optional wrapper class name. */
  className?: string;
}

function filterTreeByKeyword(
  nodes: readonly PermissionTreeNode[],
  keyword: string,
  getLabel: (code: string) => string,
): PermissionTreeNode[] {
  const result: PermissionTreeNode[] = [];
  for (const node of nodes) {
    const filteredChildren = filterTreeByKeyword(node.children, keyword, getLabel);
    const label = getLabel(node.code).toLowerCase();
    const code = node.code.toLowerCase();
    const matchesSelf = label.includes(keyword) || code.includes(keyword);
    if (matchesSelf || filteredChildren.length > 0) {
      result.push({
        ...node,
        children: matchesSelf ? node.children : filteredChildren,
      });
    }
  }
  return result;
}

/**
 * Searchable, module-grouped Permission selector constrained to Permissions grantable by the
 * current User's Authorization Snapshot. Shared across AI Agent management consoles (`/agent/skills`
 * and `/agent/mcp`).
 */
export function PermissionSelector({
  value,
  onChange,
  permissions: providedPermissions,
  restrictToGrantable = true,
  idPrefix,
  searchPlaceholder,
  searchAriaLabel,
  maxHeightClassName = "max-h-60",
  invalid,
  ariaDescribedBy,
  ariaLabelledBy,
  className,
}: PermissionSelectorProps) {
  const tAgent = useTranslations("agent.skills");
  const tPermissions = useTranslations("permissions");
  const authz = useAuthz();
  const generatedPrefix = useId();
  const prefix = idPrefix ?? generatedPrefix;
  const [keyword, setKeyword] = useState("");

  const permissionsQuery = $api.useQuery(
    "get",
    "/api/permissions",
    {},
    { enabled: providedPermissions === undefined },
  );

  const rawPermissions = providedPermissions ?? permissionsQuery.data?.items ?? EMPTY_PERMISSIONS;
  const isSuperAdmin = Boolean(authz?.isSuperAdmin);
  const heldPermSet = useMemo(
    () => new Set<string>(authz?.permissions ?? []),
    [authz?.permissions],
  );
  const selectedSet = useMemo(() => new Set<string>(value), [value]);

  const permissionTree = useMemo(() => buildTree(rawPermissions), [rawPermissions]);

  const getLabel = (code: string) => getPermissionLabel(tPermissions, code);

  const normalizedKeyword = keyword.trim().toLowerCase();
  const filteredTree = useMemo(
    () =>
      normalizedKeyword
        ? filterTreeByKeyword(permissionTree, normalizedKeyword, (code) =>
            getPermissionLabel(tPermissions, code),
          )
        : permissionTree,
    [normalizedKeyword, permissionTree, tPermissions],
  );

  const isGrantable = (code: string) =>
    !restrictToGrantable || isSuperAdmin || heldPermSet.has(code);

  const toggleCode = (code: string, checked: boolean) => {
    if (!isGrantable(code) && checked) return;
    const next = new Set(value);
    if (checked) {
      next.add(code);
    } else {
      next.delete(code);
    }
    onChange(Array.from(next));
  };

  const renderNodes = (nodes: readonly PermissionTreeNode[], depth: number) =>
    nodes.map((node) => {
      const checked = selectedSet.has(node.code);
      const grantable = isGrantable(node.code);
      const disabled = !grantable && !checked;
      const checkboxId = `${prefix}-${node.code.replaceAll(":", "-")}`;
      const isGroupRoot = depth === 0 && node.children.length > 0;
      const labelText = getLabel(node.code);

      return (
        <div
          className={cn(
            isGroupRoot && "mb-2 rounded-lg border border-border/60 bg-muted/20 p-1.5 last:mb-0",
          )}
          key={node.code}
        >
          <label
            className={cn(
              "flex items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors",
              disabled ? "cursor-not-allowed opacity-55" : "cursor-pointer hover:bg-muted/80",
            )}
            htmlFor={checkboxId}
            style={{
              paddingInlineStart: `${Math.max(depth - (isGroupRoot ? 0 : 1), 0) * 18 + 8}px`,
            }}
          >
            <Checkbox
              checked={checked}
              disabled={disabled}
              id={checkboxId}
              onCheckedChange={(next) => toggleCode(node.code, next === true)}
            />
            <span className={cn("font-medium", isGroupRoot && "text-foreground")}>{labelText}</span>
            <code className="rounded bg-muted/70 px-1 py-0.5 text-[10px] text-muted-foreground">
              {node.code}
            </code>
            {!grantable ? (
              <span className="ms-auto text-[10px] text-muted-foreground">
                {tAgent("permissionNotGrantable")}
              </span>
            ) : null}
          </label>
          {node.children.length > 0 ? renderNodes(node.children, depth + 1) : null}
        </div>
      );
    });

  const placeholderText = searchPlaceholder ?? tAgent("permissionSearchPlaceholder");
  const ariaLabelText = searchAriaLabel ?? tAgent("permissionSearchAria");

  return (
    <div
      aria-describedby={ariaDescribedBy}
      aria-invalid={invalid || undefined}
      aria-labelledby={ariaLabelledBy}
      className={cn("space-y-2", className)}
    >
      <div className="flex items-center gap-2">
        <Input
          aria-label={ariaLabelText}
          className="h-8 text-xs"
          onChange={(event) => setKeyword(event.currentTarget.value)}
          placeholder={placeholderText}
          type="search"
          value={keyword}
        />
        {value.length > 0 ? (
          <Button
            className="shrink-0"
            onClick={() => onChange([])}
            size="sm"
            type="button"
            variant="ghost"
          >
            {tAgent("clearPermissions")}
          </Button>
        ) : null}
      </div>

      {value.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {value.map((code) => (
            <Badge className="gap-1 font-normal" key={code} variant="secondary">
              <span>{getLabel(code)}</span>
              <code className="text-[10px] text-muted-foreground">{code}</code>
            </Badge>
          ))}
        </div>
      ) : null}

      {providedPermissions === undefined && permissionsQuery.isPending ? (
        <div className="space-y-2 rounded-lg border bg-background p-3">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-5 w-3/4" />
        </div>
      ) : (
        <ScrollArea
          className={cn(maxHeightClassName, "min-h-44 shrink-0 rounded-lg border bg-background")}
        >
          <div className="p-2 pe-3">
            {filteredTree.length > 0 ? (
              renderNodes(filteredTree, 0)
            ) : (
              <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                {tAgent("permissionEmpty")}
              </p>
            )}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}
