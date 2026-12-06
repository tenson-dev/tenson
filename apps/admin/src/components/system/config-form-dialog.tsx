import type { ApiComponents } from "@workspace/api-client";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { type SubmitEvent, useEffect, useRef, useState } from "react";

import { apiFetchClient } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";

export type SystemConfigItem = ApiComponents["schemas"]["SystemConfigItem"];

export const CONFIG_INVALIDATE_KEYS = [
  ["get", "/api/configs"],
  ["get", "/api/configs/by-key/{key}"],
] as const;

export function ConfigFormDialog({
  open,
  editing,
  onOpenChange,
}: {
  open: boolean;
  editing: SystemConfigItem | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [configKey, setConfigKey] = useState(editing?.configKey ?? "");
  const [name, setName] = useState(editing?.name ?? "");
  const [configValue, setConfigValue] = useState(editing?.configValue ?? "");
  const [isBuiltin, setIsBuiltin] = useState(editing?.isBuiltin ?? false);
  const [remark, setRemark] = useState(editing?.remark ?? "");
  const action = useApiAction();
  const mountedRef = useRef(true);

  const isLockedBuiltin = Boolean(editing?.isBuiltin);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const ok = editing
      ? await action.run(
          ({ idempotencyKey }) =>
            apiFetchClient.PATCH("/api/configs/{id}", {
              headers: { "Idempotency-Key": idempotencyKey },
              params: { path: { id: editing.id } },
              body: {
                ...(isLockedBuiltin ? {} : { configKey: configKey.trim(), isBuiltin }),
                name: name.trim(),
                configValue,
                remark: remark.trim() || null,
              },
            }),
          {
            fallbackError: "更新系统参数失败",
            successMessage: "系统参数已更新，对应 Redis 缓存已刷新",
            invalidateKeys: CONFIG_INVALIDATE_KEYS,
          },
        )
      : await action.run(
          ({ idempotencyKey }) =>
            apiFetchClient.POST("/api/configs", {
              headers: { "Idempotency-Key": idempotencyKey },
              body: {
                configKey: configKey.trim(),
                name: name.trim(),
                configValue,
                isBuiltin,
                remark: remark.trim() || null,
              },
            }),
          {
            fallbackError: "新增系统参数失败",
            successMessage: "系统参数创建成功",
            invalidateKeys: CONFIG_INVALIDATE_KEYS,
          },
        );

    if (ok && mountedRef.current) {
      onOpenChange(false);
    }
  };

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && action.pending) return;
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "编辑系统参数" : "新增系统参数"}</DialogTitle>
          <DialogDescription>
            {isLockedBuiltin
              ? "内置系统参数仅允许修改参数名称、参数值与备注，参数键和内置标识受保护不可变更。"
              : "维护运行期全局参数；提交后对应 Redis 缓存将立即失效。"}
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
          <div className="space-y-1.5">
            <label className="text-xs font-medium" htmlFor="cfg-key">
              参数键 (configKey) *
            </label>
            <input
              className="h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:bg-muted/50 disabled:text-muted-foreground"
              disabled={isLockedBuiltin}
              id="cfg-key"
              maxLength={100}
              minLength={2}
              onChange={(event) => setConfigKey(event.target.value)}
              pattern="^[a-zA-Z][a-zA-Z0-9._-]*$"
              placeholder="例如 sys.export.retentionDays"
              required
              title="长度 2–100，须以字母开头，仅允许字母、数字、点、下划线和连字符"
              value={configKey}
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium" htmlFor="cfg-name">
              参数名称 *
            </label>
            <input
              className="h-9 w-full rounded-lg border border-input bg-background px-3 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              id="cfg-name"
              onChange={(event) => setName(event.target.value)}
              placeholder="例如 导出文件保留天数"
              required
              value={name}
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium" htmlFor="cfg-value">
              参数值 (configValue)
            </label>
            <textarea
              className="min-h-24 w-full rounded-lg border border-input bg-background p-2.5 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              id="cfg-value"
              maxLength={4000}
              onChange={(event) => setConfigValue(event.target.value)}
              placeholder="输入参数配置值（文本、数字或 JSON 字符串，允许留空）"
              value={configValue}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border bg-muted/20 px-3 py-2.5">
            <div>
              <p className="text-xs font-medium">系统内置参数</p>
              <p className="text-[11px] text-muted-foreground">
                {isLockedBuiltin
                  ? "当前参数为受保护内置项，不可取消内置标识或删除。"
                  : "开启后该参数将受到保护，禁止在后台删除或修改参数键。"}
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium">
              <input
                checked={isBuiltin}
                disabled={isLockedBuiltin}
                onChange={(event) => setIsBuiltin(event.target.checked)}
                type="checkbox"
              />
              内置
            </label>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium" htmlFor="cfg-remark">
              备注
            </label>
            <textarea
              className="min-h-16 w-full rounded-lg border border-input bg-background p-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              id="cfg-remark"
              maxLength={500}
              onChange={(event) => setRemark(event.target.value)}
              placeholder="说明参数作用范围与默认值约束"
              value={remark}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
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
              {action.pending ? "保存中..." : "保存"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
