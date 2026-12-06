import type { ApiComponents } from "@workspace/api-client";
import { Button } from "@workspace/ui/components/button";
import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/components/dept-tree-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { type SubmitEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { $api, apiFetchClient } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";

export type UserItem = ApiComponents["schemas"]["UserItem"];
export type AssignableRole = ApiComponents["schemas"]["RoleItem"];

const USER_INVALIDATE_KEYS = [["get", "/api/users"], ["authz"]] as const;

function toggleId(list: number[], id: number): number[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

export function CreateUserDialog({
  open,
  defaultDeptId,
  deptTreeOptions,
  assignableRoles,
  onOpenChange,
}: {
  open: boolean;
  defaultDeptId: number | null;
  deptTreeOptions: readonly DeptTreeNode[];
  assignableRoles: readonly AssignableRole[];
  onOpenChange: (open: boolean) => void;
}) {
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [deptId, setDeptId] = useState<number | null>(defaultDeptId);
  const [roleIds, setRoleIds] = useState<number[]>([]);
  const action = useApiAction();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!deptId) {
      toast.error("新增用户必须选择归属部门");
      return;
    }
    const ok = await action.run(
      ({ idempotencyKey }) =>
        apiFetchClient.POST("/api/users", {
          headers: { "Idempotency-Key": idempotencyKey },
          body: {
            username: username.trim(),
            name: name.trim(),
            email: email.trim(),
            ...(phone.trim() ? { phone: phone.trim() } : {}),
            password,
            deptId,
            roleIds,
          },
        }),
      {
        fallbackError: "创建用户失败",
        successMessage: "用户创建成功",
        invalidateKeys: USER_INVALIDATE_KEYS,
      },
    );
    if (ok && mountedRef.current) {
      onOpenChange(false);
    }
  };

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!action.pending) onOpenChange(nextOpen);
      }}
      open={open}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>新增用户</DialogTitle>
          <DialogDescription>
            新用户必须归属于唯一部门，且仅允许分配当前操作者权限范围内的角色。
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="user-create-username">
                用户名
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="user-create-username"
                onChange={(event) => setUsername(event.target.value)}
                required
                value={username}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="user-create-name">
                姓名
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="user-create-name"
                onChange={(event) => setName(event.target.value)}
                required
                value={name}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="user-create-email">
                邮箱
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="user-create-email"
                onChange={(event) => setEmail(event.target.value)}
                required
                type="email"
                value={email}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="user-create-password">
                初始密码（至少 8 位）
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="user-create-password"
                minLength={8}
                onChange={(event) => setPassword(event.target.value)}
                required
                type="password"
                value={password}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-sm font-medium" htmlFor="user-create-phone">
              手机号（可选，AES-256-GCM 加密存储）
            </label>
            <input
              className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
              id="user-create-phone"
              onChange={(event) => setPhone(event.target.value)}
              placeholder="例如 13812348888"
              type="tel"
              value={phone}
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-sm font-medium">归属部门（必选）</div>
            <DeptTreeSelect
              mode="single"
              nodes={deptTreeOptions}
              onChange={setDeptId}
              value={deptId}
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-sm font-medium">分配角色（可多选）</div>
            <div className="flex flex-wrap gap-2 rounded-lg border p-3">
              {assignableRoles.map((role) => (
                <label className="flex cursor-pointer items-center gap-1.5 text-xs" key={role.id}>
                  <input
                    checked={roleIds.includes(role.id)}
                    className="size-3.5 accent-primary"
                    onChange={() => setRoleIds((prev) => toggleId(prev, role.id))}
                    type="checkbox"
                  />
                  <span>{role.name}</span>
                </label>
              ))}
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
              {action.pending ? "创建中..." : "确认新增"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EditUserDialog({
  target,
  deptTreeOptions,
  assignableRoles,
  onClose,
}: {
  target: UserItem | null;
  deptTreeOptions: readonly DeptTreeNode[];
  assignableRoles: readonly AssignableRole[];
  onClose: () => void;
}) {
  const [name, setName] = useState(target?.name ?? "");
  const [email, setEmail] = useState(target?.email ?? "");
  const [phone, setPhone] = useState("");
  const [clearPhone, setClearPhone] = useState(false);
  const [deptId, setDeptId] = useState<number | null>(target?.deptId ?? null);
  const [roleIds, setRoleIds] = useState<number[]>(() => [...(target?.roleIds ?? [])]);
  const action = useApiAction();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!target) return;
    if (!deptId) {
      toast.error("归属部门不能为空");
      return;
    }
    const ok = await action.run(
      ({ idempotencyKey }) =>
        apiFetchClient.PATCH("/api/users/{id}", {
          headers: { "Idempotency-Key": idempotencyKey },
          params: { path: { id: target.id } },
          body: {
            name: name.trim(),
            email: email.trim(),
            ...(clearPhone ? { phone: null } : phone.trim() ? { phone: phone.trim() } : {}),
            deptId,
            roleIds,
          },
        }),
      {
        fallbackError: "更新用户失败",
        successMessage: "用户信息已更新，权限快照已同步刷新",
        invalidateKeys: USER_INVALIDATE_KEYS,
      },
    );
    if (ok && mountedRef.current) {
      onClose();
    }
  };

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !action.pending) onClose();
      }}
      open={Boolean(target)}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{`编辑用户：${target?.name ?? ""}`}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="user-edit-name">
                姓名
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="user-edit-name"
                onChange={(event) => setName(event.target.value)}
                required
                value={name}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="user-edit-email">
                邮箱
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="user-edit-email"
                onChange={(event) => setEmail(event.target.value)}
                required
                type="email"
                value={email}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="block text-sm font-medium" htmlFor="user-edit-phone">
                手机号（可选，留空保持不变）
              </label>
              {target?.phoneMasked ? (
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                  <input
                    checked={clearPhone}
                    className="size-3.5 accent-primary"
                    onChange={(event) => {
                      setClearPhone(event.target.checked);
                      if (event.target.checked) setPhone("");
                    }}
                    type="checkbox"
                  />
                  <span>清空手机号</span>
                </label>
              ) : null}
            </div>
            <input
              className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm disabled:opacity-50"
              disabled={clearPhone}
              id="user-edit-phone"
              onChange={(event) => setPhone(event.target.value)}
              placeholder={
                target?.phoneMasked
                  ? `当前 ${target.phoneMasked}，输入新手机号以覆盖`
                  : "例如 13812348888"
              }
              type="tel"
              value={phone}
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-sm font-medium">归属部门（调岗将即时刷新权限快照）</div>
            <DeptTreeSelect
              mode="single"
              nodes={deptTreeOptions}
              onChange={setDeptId}
              value={deptId}
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-sm font-medium">分配角色</div>
            <div className="flex flex-wrap gap-2 rounded-lg border p-3">
              {assignableRoles.map((role) => (
                <label className="flex cursor-pointer items-center gap-1.5 text-xs" key={role.id}>
                  <input
                    checked={roleIds.includes(role.id)}
                    className="size-3.5 accent-primary"
                    onChange={() => setRoleIds((prev) => toggleId(prev, role.id))}
                    type="checkbox"
                  />
                  <span>{role.name}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button
              disabled={action.pending}
              onClick={onClose}
              size="sm"
              type="button"
              variant="outline"
            >
              取消
            </Button>
            <Button disabled={action.pending} size="sm" type="submit">
              {action.pending ? "保存中..." : "保存修改"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ResetPasswordDialog({
  target,
  onClose,
}: {
  target: UserItem | null;
  onClose: () => void;
}) {
  const [newPassword, setNewPassword] = useState("");
  const action = useApiAction();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!target) return;
    const ok = await action.run(
      ({ idempotencyKey }) =>
        apiFetchClient.POST("/api/users/{id}/reset-password", {
          headers: { "Idempotency-Key": idempotencyKey },
          params: { path: { id: target.id } },
          body: { newPassword },
        }),
      {
        fallbackError: "重置密码失败",
        successMessage: `已重置用户「${target.name}」的登录密码`,
      },
    );
    if (ok && mountedRef.current) {
      onClose();
    }
  };

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !action.pending) onClose();
      }}
      open={Boolean(target)}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{`重置密码：${target?.name ?? ""}`}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <div className="space-y-1.5">
            <label className="block text-sm font-medium" htmlFor="user-reset-password">
              新密码（至少 8 位）
            </label>
            <input
              className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
              id="user-reset-password"
              minLength={8}
              onChange={(event) => setNewPassword(event.target.value)}
              required
              type="password"
              value={newPassword}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              disabled={action.pending}
              onClick={onClose}
              size="sm"
              type="button"
              variant="outline"
            >
              取消
            </Button>
            <Button disabled={action.pending} size="sm" type="submit">
              {action.pending ? "提交中..." : "确认重置"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RevealPhoneDialog({
  target,
  onClose,
}: {
  target: UserItem | null;
  onClose: () => void;
}) {
  const revealQuery = $api.useQuery(
    "get",
    "/api/users/{id}/phone",
    {
      params: { path: { id: target?.id ?? "" } },
    },
    {
      enabled: Boolean(target),
      staleTime: 0,
      gcTime: 0,
      retry: false,
    },
  );

  const revealedPhone = revealQuery.data?.phone ?? null;

  const handleCopy = async () => {
    if (!revealedPhone) return;
    try {
      await navigator.clipboard.writeText(revealedPhone);
      toast.success("已复制手机号");
    } catch {
      toast.error("复制失败，请手动复制");
    }
  };

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      open={Boolean(target)}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{`查看明文手机号：${target?.name ?? ""}`}</DialogTitle>
          <DialogDescription>
            此次敏感字段明文查看已自动写入操作审计日志（system:user:view-phone）。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {revealQuery.isPending ? (
            <div className="h-12 animate-pulse rounded-lg bg-muted" />
          ) : revealQuery.isError ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
              <p>解密查看手机号失败，请检查权限或稍后重试。</p>
              <Button
                className="mt-2"
                onClick={() => void revealQuery.refetch()}
                size="xs"
                type="button"
                variant="outline"
              >
                重试
              </Button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
              <span className="font-mono text-base font-semibold tracking-wide">
                {revealedPhone ?? "未设置手机号"}
              </span>
              {revealedPhone ? (
                <Button onClick={() => void handleCopy()} size="xs" type="button" variant="outline">
                  复制
                </Button>
              ) : null}
            </div>
          )}

          <div className="flex justify-end">
            <Button onClick={onClose} size="sm" type="button" variant="outline">
              关闭
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
