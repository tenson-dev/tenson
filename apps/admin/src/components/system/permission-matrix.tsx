import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { collectSubtreeValues, type PermissionCode } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import { Checkbox } from "@tenson/ui/components/checkbox";
import { Input } from "@tenson/ui/components/input";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { cn } from "@tenson/ui/lib/utils";
import { useId, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { changePermissions, visiblePermissions, type PermissionTreeNode } from "./role-matrix";

export function PermissionMatrix({
  tree,
  grantable,
  value,
  onChange,
}: {
  tree: readonly PermissionTreeNode[];
  grantable: ReadonlySet<string>;
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const t = useTranslations("system.roles");
  const labels = useTranslations("permissions");
  const id = useId();
  const [query, setQuery] = useState("");
  const [moduleCode, setModuleCode] = useState("");
  const [collapsed, setCollapsed] = useState(new Set<number>());
  const selected = new Set(value);
  const modules = useMemo(
    () =>
      tree.map((root) => ({
        code: root.code,
        codes: collectSubtreeValues(root, (item) => item.code),
      })),
    [tree],
  );
  const { rows, visible } = useMemo(
    () =>
      visiblePermissions(
        tree,
        moduleCode,
        query,
        (code) => labels(code as PermissionCode),
        collapsed,
      ),
    [tree, moduleCode, query, labels, collapsed],
  );
  const all = [{ code: "", codes: modules.flatMap((module) => module.codes) }, ...modules];
  const toggle = (nodeId: number) => {
    const next = new Set(collapsed);
    if (next.has(nodeId)) next.delete(nodeId);
    else next.add(nodeId);
    setCollapsed(next);
  };
  return (
    <div className="grid min-w-0 rounded-xl border md:grid-cols-[13rem_minmax(0,1fr)]">
      <ScrollArea className="max-h-44 bg-muted/30 md:max-h-[52dvh]">
        <nav aria-label={t("modules")} className="space-y-1 p-2">
          {all.map(({ code, codes }) => (
            <Button
              type="button"
              key={code}
              aria-pressed={moduleCode === code}
              variant={moduleCode === code ? "secondary" : "ghost"}
              size="sm"
              className="w-full justify-between"
              onClick={() => {
                setModuleCode(code);
                setCollapsed(new Set());
              }}
            >
              {code ? labels(code as PermissionCode) : t("allModules")}
              <span className="text-xs text-muted-foreground tabular-nums">
                {codes.filter((item) => selected.has(item)).length}/{codes.length}
              </span>
            </Button>
          ))}
        </nav>
      </ScrollArea>
      <div className="min-w-0 border-t md:border-t-0 md:border-l">
        <div className="space-y-2 border-b p-3">
          <Input
            type="search"
            aria-label={t("findPermission")}
            placeholder={t("findPermission")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setCollapsed(new Set());
            }}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            {(["select", "clear", "invert"] as const).map((action) => (
              <Button
                size="xs"
                variant="outline"
                type="button"
                key={action}
                disabled={!visible.some((code) => grantable.has(code))}
                onClick={() => onChange(changePermissions(value, visible, grantable, action))}
              >
                {t(action)}
              </Button>
            ))}
            <div className="ms-auto flex items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setCollapsed(new Set())}
              >
                {t("expand")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() =>
                  setCollapsed(
                    new Set(tree.flatMap((root) => collectSubtreeValues(root, (node) => node.id))),
                  )
                }
              >
                {t("collapse")}
              </Button>
            </div>
          </div>
        </div>
        <ScrollArea className="h-[40dvh]">
          <div className="p-2">
            {!rows.length && <p className="p-3 text-sm text-muted-foreground">{t("noMatches")}</p>}
            {rows.map(({ node, depth, affected }) => {
              const enabled = affected.filter((code) => grantable.has(code));
              const total = enabled.filter((code) => selected.has(code)).length;
              const label = labels(node.code as PermissionCode);
              const expanded = !collapsed.has(node.id);
              const checkboxId = id + "-" + node.id;
              const disabled = !grantable.has(node.code);
              return (
                <div
                  key={node.id}
                  className="flex items-center rounded-md py-1 pe-2 hover:bg-muted"
                  style={{ paddingInlineStart: depth * 18 }}
                >
                  {node.children.length ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-expanded={expanded}
                      aria-label={label}
                      onClick={() => toggle(node.id)}
                    >
                      <HugeiconsIcon
                        aria-hidden
                        className={cn(
                          "size-3.5 text-muted-foreground transition-transform",
                          expanded ? "rotate-90" : "rtl:rotate-180",
                        )}
                        icon={ArrowRight01Icon}
                        strokeWidth={1.8}
                      />
                    </Button>
                  ) : (
                    <span className="size-6" />
                  )}
                  <label
                    className="flex min-w-0 flex-1 flex-wrap items-center gap-2 px-1 py-1 text-xs has-disabled:text-muted-foreground"
                    htmlFor={checkboxId}
                  >
                    <Checkbox
                      id={checkboxId}
                      disabled={disabled}
                      checked={
                        total > 0 && total < enabled.length
                          ? "indeterminate"
                          : disabled
                            ? selected.has(node.code)
                            : total > 0
                      }
                      onCheckedChange={(checked) =>
                        onChange(
                          changePermissions(
                            value,
                            affected,
                            grantable,
                            checked === true ? "select" : "clear",
                          ),
                        )
                      }
                    />
                    <span className="font-medium">{label}</span>
                    <code className="text-[11px] break-all text-muted-foreground/70">
                      {node.code}
                    </code>
                  </label>
                </div>
              );
            })}
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}
