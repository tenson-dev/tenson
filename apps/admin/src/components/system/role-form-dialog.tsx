import type { ApiComponents } from "@workspace/api-client";
import {
  collectSubtreeValues,
  DATA_SCOPES,
  type DataScope,
  DICT_CODES,
  type TreeNode,
} from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/components/dept-tree-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { type SubmitEvent, useState } from "react";

import { useApiAction } from "../../lib/api-action";
import { DictSelect } from "../dict-tag";

export type RoleItem = ApiComponents["schemas"]["RoleItem"];
export type PermissionCatalogItem = ApiComponents["schemas"]["PermissionCatalogItem"];
export type PermissionTreeNode = TreeNode<PermissionCatalogItem>;

export const DATA_SCOPE_LABELS: Record<DataScope, string> = {
  ALL: "全部数据",
  CUSTOM: "自定义部门",
  DEPT: "仅本部门",
  DEPT_AND_CHILD: "本部门及以下",
  SELF: "仅本人",
};

const DATA_SCOPE_SELECT_ITEMS = (
  Object.entries(DATA_SCOPE_LABELS) as Array<[DataScope, string]>
).map(([value, label]) => ({
  value,
  label: `${label} (${value})`,
}));

const ROLE_INVALIDATE_KEYS = [["get", "/api/roles"], ["authz"]] as const;

export function RoleFormDialog({
  open,
  editingRole,
  permissionTree,
  deptTreeOptions,
  isSuperAdmin,
  heldPermSet,
  onOpenChange,
}: {
  open: boolean;
  editingRole: RoleItem | null;
  permissionTree: readonly PermissionTreeNode[];
  deptTreeOptions: readonly DeptTreeNode[];
  isSuperAdmin: boolean;
  heldPermSet: ReadonlySet<string>;
  onOpenChange: (open: boolean) => void;
}) {
  const [code, setCode] = useState(editingRole?.code ?? "");
  const [name, setName] = useState(editingRole?.name ?? "");
  const [status, setStatus] = useState<"active" | "disabled">(editingRole?.status ?? "active");
  const [dataScope, setDataScope] = useState<DataScope>(editingRole?.dataScope ?? DATA_SCOPES.SELF);
  const [permCodes, setPermCodes] = useState<string[]>(() => [
    ...(editingRole?.permissionCodes ?? []),
  ]);
  const [customDeptIds, setCustomDeptIds] = useState<number[]>(() => [
    ...(editingRole?.customDeptIds ?? []),
  ]);
  const action = useApiAction();

  const togglePermissionNode = (node: PermissionTreeNode, checked: boolean) => {
    const affected = collectSubtreeValues(node, (item) => item.code).filter(
      (itemCode) => isSuperAdmin || heldPermSet.has(itemCode),
    );
    setPermCodes((prev) => {
      const next = new Set(prev);
      for (const itemCode of affected) {
        if (checked) {
          next.add(itemCode);
        } else {
          next.delete(itemCode);
        }
      }
      return Array.from(next);
    });
  };

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const effectiveCustomDepts = dataScope === DATA_SCOPES.CUSTOM ? customDeptIds : [];
    if (editingRole) {
      await action.run(
        (api) =>
          api.PATCH("/api/roles/{id}", {
            params: { path: { id: editingRole.id } },
            body: {
              name: name.trim(),
              status,
              dataScope,
              permissionCodes: permCodes,
              customDeptIds: effectiveCustomDepts,
            },
          }),
        {
          fallbackError: "更新角色失败",
          successMessage: "角色权限与数据范围已更新，关联用户无需重新登录即可生效",
          invalidateKeys: ROLE_INVALIDATE_KEYS,
          onSuccess: () => onOpenChange(false),
        },
      );
      return;
    }

    await action.run(
      (api) =>
        api.POST("/api/roles", {
          body: {
            code: code.trim().toLowerCase(),
            name: name.trim(),
            status,
            dataScope,
            permissionCodes: permCodes,
            customDeptIds: effectiveCustomDepts,
          },
        }),
      {
        fallbackError: "新增角色失败",
        successMessage: "角色创建成功",
        invalidateKeys: ROLE_INVALIDATE_KEYS,
        onSuccess: () => onOpenChange(false),
      },
    );
  };

  const renderPermissionNodes = (nodes: readonly PermissionTreeNode[], depth: number) =>
    nodes.map((node) => {
      const checked = permCodes.includes(node.code);
      const disabled = !isSuperAdmin && !heldPermSet.has(node.code);
      return (
        <div key={node.id}>
          <label
            className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted"
            style={{ paddingLeft: `${depth * 18 + 8}px` }}
          >
            <Checkbox
              checked={checked}
              disabled={disabled}
              onCheckedChange={(next) => togglePermissionNode(node, next === true)}
            />
            <span className="font-medium">{node.name}</span>
            <code className="text-[10px] text-muted-foreground">{node.code}</code>
          </label>
          {node.children.length > 0 ? renderPermissionNodes(node.children, depth + 1) : null}
        </div>
      );
    });

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!action.pending) onOpenChange(nextOpen);
      }}
      open={open}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editingRole ? `编辑角色：${editingRole.name}` : "新增角色"}</DialogTitle>
          <DialogDescription>非超级管理员仅可授予自身持有的权限码与数据范围。</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="role-code">
                角色编码
              </label>
              <Input
                className="rounded-lg border-input bg-background"
                disabled={Boolean(editingRole)}
                id="role-code"
                onChange={(event) => setCode(event.target.value)}
                placeholder="例如：dept_manager"
                required
                value={code}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="role-name">
                角色名称
              </label>
              <Input
                className="rounded-lg border-input bg-background"
                id="role-name"
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：部门经理"
                required
                value={name}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="role-datascope">
                数据范围 (Data Scope)
              </label>
              <Select<DataScope>
                items={DATA_SCOPE_SELECT_ITEMS}
                onValueChange={(next) => {
                  if (next) setDataScope(next);
                }}
                value={dataScope}
              >
                <SelectTrigger
                  className="w-full rounded-lg border-input bg-background"
                  id="role-datascope"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DATA_SCOPE_SELECT_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="role-status">
                状态
              </label>
              <DictSelect
                code={DICT_CODES.COMMON_STATUS}
                id="role-status"
                onChange={(nextStatus) => {
                  if (nextStatus === "active" || nextStatus === "disabled") {
                    setStatus(nextStatus);
                  }
                }}
                value={status}
              />
            </div>
          </div>

          {dataScope === DATA_SCOPES.CUSTOM ? (
            <div className="space-y-1.5">
              <div className="text-sm font-medium">自定义数据范围部门（多选）</div>
              <DeptTreeSelect
                mode="multiple"
                nodes={deptTreeOptions}
                onChange={setCustomDeptIds}
                value={customDeptIds}
              />
            </div>
          ) : null}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">功能权限树</span>
              <span className="text-xs text-muted-foreground">已勾选 {permCodes.length} 项</span>
            </div>
            <div className="max-h-64 overflow-y-auto rounded-lg border bg-background p-2">
              {renderPermissionNodes(permissionTree, 0)}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button
              disabled={action.pending}
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              取消
            </Button>
            <Button disabled={action.pending} size="sm" type="submit">
              {action.pending ? "保存中..." : "保存角色"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
