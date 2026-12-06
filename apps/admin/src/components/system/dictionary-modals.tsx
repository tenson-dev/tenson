import type { ApiComponents } from "@workspace/api-client";
import { DICT_TAG_VARIANT_VALUES, type DictTagVariant } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import { type SubmitEvent, useEffect, useRef, useState } from "react";

import { apiFetchClient } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { DICT_LOOKUP_INVALIDATE_KEY } from "../../lib/dict";

export type DictTypeItem = ApiComponents["schemas"]["DictTypeItem"];
export type DictDataItem = ApiComponents["schemas"]["DictDataItem"];

export const DICT_TAG_VARIANT_LABELS: Record<DictTagVariant, string> = {
  default: "默认主色 (default)",
  secondary: "中性灰 (secondary)",
  success: "成功绿 (success)",
  warning: "警示琥珀 (warning)",
  destructive: "危险红 (destructive)",
  info: "信息蓝 (info)",
};

const DICT_TYPES_INVALIDATE_KEYS = [
  ["get", "/api/dictionaries"],
  DICT_LOOKUP_INVALIDATE_KEY,
] as const;

export function DictTypeFormDialog({
  open,
  editing,
  onOpenChange,
}: {
  open: boolean;
  editing: DictTypeItem | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [code, setCode] = useState(editing?.code ?? "");
  const [name, setName] = useState(editing?.name ?? "");
  const [status, setStatus] = useState<"active" | "disabled">(editing?.status ?? "active");
  const [remark, setRemark] = useState(editing?.remark ?? "");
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
    const ok = editing
      ? await action.run(
          ({ idempotencyKey }) =>
            apiFetchClient.PATCH("/api/dictionaries/{id}", {
              headers: { "Idempotency-Key": idempotencyKey },
              params: { path: { id: editing.id } },
              body: {
                name: name.trim(),
                status,
                remark: remark.trim() || null,
              },
            }),
          {
            fallbackError: "更新字典失败",
            successMessage: "字典已更新，对应 Redis 缓存已刷新",
            invalidateKeys: DICT_TYPES_INVALIDATE_KEYS,
          },
        )
      : await action.run(
          ({ idempotencyKey }) =>
            apiFetchClient.POST("/api/dictionaries", {
              headers: { "Idempotency-Key": idempotencyKey },
              body: {
                code: code.trim().toLowerCase(),
                name: name.trim(),
                status,
                remark: remark.trim() || null,
              },
            }),
          {
            fallbackError: "新增字典失败",
            successMessage: "字典创建成功",
            invalidateKeys: DICT_TYPES_INVALIDATE_KEYS,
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
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? `编辑字典：${editing.name}` : "新增字典"}</DialogTitle>
          <DialogDescription>
            字典编码作为全系统唯一标识（如 <code>sys_common_status</code>），创建后不可修改。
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
              <label className="block text-sm font-medium" htmlFor="dict-type-code">
                字典编码
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-sm disabled:opacity-60"
                disabled={Boolean(editing)}
                id="dict-type-code"
                maxLength={64}
                minLength={2}
                onChange={(event) => setCode(event.target.value)}
                pattern="^[a-z][a-z0-9_]*$"
                placeholder="例如：order_status"
                required
                title="长度 2–64，仅允许小写字母、数字和下划线，且须以字母开头"
                value={code}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="dict-type-name">
                字典名称
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="dict-type-name"
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：订单状态"
                required
                value={name}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-sm font-medium" htmlFor="dict-type-status">
              状态
            </label>
            <select
              className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
              id="dict-type-status"
              onChange={(event) => setStatus(event.target.value as "active" | "disabled")}
              value={status}
            >
              <option value="active">启用</option>
              <option value="disabled">停用</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="block text-sm font-medium" htmlFor="dict-type-remark">
              备注
            </label>
            <textarea
              className="min-h-20 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
              id="dict-type-remark"
              onChange={(event) => setRemark(event.target.value)}
              placeholder="可选：说明该字典的使用场景"
              value={remark}
            />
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
              {action.pending ? "保存中..." : "保存字典"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DictItemFormDialog({
  open,
  dictType,
  editing,
  onOpenChange,
}: {
  open: boolean;
  dictType: DictTypeItem | null;
  editing: DictDataItem | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [label, setLabel] = useState(editing?.label ?? "");
  const [value, setValue] = useState(editing?.value ?? "");
  const [tagVariant, setTagVariant] = useState<DictTagVariant>(editing?.tagVariant ?? "default");
  const [sortOrder, setSortOrder] = useState(String(editing?.sortOrder ?? 0));
  const [isDefault, setIsDefault] = useState(editing?.isDefault ?? false);
  const [status, setStatus] = useState<"active" | "disabled">(editing?.status ?? "active");
  const [remark, setRemark] = useState(editing?.remark ?? "");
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
    if (!dictType) return;

    const invalidateKeys = [
      ["get", "/api/dictionaries"],
      ["get", "/api/dictionaries/{typeId}/items"],
      DICT_LOOKUP_INVALIDATE_KEY,
    ] as const;

    const parsedSort = Number.parseInt(sortOrder, 10) || 0;
    const ok = editing
      ? await action.run(
          ({ idempotencyKey }) =>
            apiFetchClient.PATCH("/api/dictionaries/{typeId}/items/{itemId}", {
              headers: { "Idempotency-Key": idempotencyKey },
              params: { path: { typeId: dictType.id, itemId: editing.id } },
              body: {
                label: label.trim(),
                value: value.trim(),
                tagVariant,
                sortOrder: parsedSort,
                isDefault,
                status,
                remark: remark.trim() || null,
              },
            }),
          {
            fallbackError: "更新字典项失败",
            successMessage: "字典项已更新，缓存已即时失效",
            invalidateKeys,
          },
        )
      : await action.run(
          ({ idempotencyKey }) =>
            apiFetchClient.POST("/api/dictionaries/{typeId}/items", {
              headers: { "Idempotency-Key": idempotencyKey },
              params: { path: { typeId: dictType.id } },
              body: {
                label: label.trim(),
                value: value.trim(),
                tagVariant,
                sortOrder: parsedSort,
                isDefault,
                status,
                remark: remark.trim() || null,
              },
            }),
          {
            fallbackError: "新增字典项失败",
            successMessage: "字典项创建成功",
            invalidateKeys,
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
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editing ? `编辑字典项：${editing.label}` : `新增字典项（${dictType?.name ?? ""}）`}
          </DialogTitle>
          <DialogDescription>
            保存后自动失效 <code>dict:type:{dictType?.code ?? ""}</code> 缓存，业务页面即时生效。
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
              <label className="block text-sm font-medium" htmlFor="dict-item-label">
                显示标签
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="dict-item-label"
                onChange={(event) => setLabel(event.target.value)}
                placeholder="例如：正常"
                required
                value={label}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="dict-item-value">
                字典值
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 font-mono text-sm"
                id="dict-item-value"
                onChange={(event) => setValue(event.target.value)}
                placeholder="例如：active"
                required
                value={value}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="dict-item-variant">
                标签样式
              </label>
              <select
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="dict-item-variant"
                onChange={(event) => setTagVariant(event.target.value as DictTagVariant)}
                value={tagVariant}
              >
                {DICT_TAG_VARIANT_VALUES.map((variant) => (
                  <option key={variant} value={variant}>
                    {DICT_TAG_VARIANT_LABELS[variant]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <div className="text-sm font-medium">实时预览</div>
              <div className="flex h-9 items-center rounded-lg border bg-muted/30 px-3">
                <DictBadge variant={tagVariant}>{label.trim() || "示例标签"}</DictBadge>
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="dict-item-sort">
                排序值
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="dict-item-sort"
                max={999999}
                min={0}
                onChange={(event) => setSortOrder(event.target.value)}
                type="number"
                value={sortOrder}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="dict-item-status">
                状态
              </label>
              <select
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="dict-item-status"
                onChange={(event) => setStatus(event.target.value as "active" | "disabled")}
                value={status}
              >
                <option value="active">启用</option>
                <option value="disabled">停用</option>
              </select>
            </div>
            <div className="flex items-end pb-2">
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  checked={isDefault}
                  className="size-4 accent-primary"
                  onChange={(event) => setIsDefault(event.target.checked)}
                  type="checkbox"
                />
                <span>设为默认项</span>
              </label>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-sm font-medium" htmlFor="dict-item-remark">
              备注
            </label>
            <input
              className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
              id="dict-item-remark"
              onChange={(event) => setRemark(event.target.value)}
              placeholder="可选备注"
              value={remark}
            />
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
              {action.pending ? "保存中..." : "保存字典项"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
