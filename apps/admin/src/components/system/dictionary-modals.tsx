import type { ApiComponents } from "@workspace/api-client";
import { DICT_TAG_VARIANT_VALUES, type DictTagVariant } from "@workspace/shared";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import { Input } from "@workspace/ui/components/input";
import { NumberInput } from "@workspace/ui/components/number-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Textarea } from "@workspace/ui/components/textarea";
import { useState } from "react";

import { useApiAction } from "../../lib/api-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import {
  DICT_ITEM_SORT_ORDER_MAX,
  INTEGER_NUMBER_FORMAT,
  normalizeSortOrder,
  useSyncedNumberInput,
} from "../../lib/sort-order";
import { FormDialog } from "../form-dialog";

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

const STATUS_SELECT_ITEMS: Array<{ value: "active" | "disabled"; label: string }> = [
  { value: "active", label: "启用" },
  { value: "disabled", label: "停用" },
];

const TAG_VARIANT_SELECT_ITEMS = DICT_TAG_VARIANT_VALUES.map((variant) => ({
  value: variant,
  label: DICT_TAG_VARIANT_LABELS[variant],
}));

export interface DictTypeFormDialogProps {
  open: boolean;
  editing: DictTypeItem | null;
  onOpenChange: (open: boolean) => void;
}

export function DictTypeFormDialog(props: DictTypeFormDialogProps) {
  if (!props.open) return null;
  return <DictTypeFormDialogBody {...props} key={props.editing?.id ?? "create"} />;
}

function DictTypeFormDialogBody({ open, editing, onOpenChange }: DictTypeFormDialogProps) {
  const [code, setCode] = useState(editing?.code ?? "");
  const [name, setName] = useState(editing?.name ?? "");
  const [status, setStatus] = useState<"active" | "disabled">(editing?.status ?? "active");
  const [remark, setRemark] = useState(editing?.remark ?? "");
  const action = useApiAction();

  const handleSubmit = async () => {
    if (editing) {
      await action.run(
        (api) =>
          api.PATCH("/api/dictionaries/{id}", {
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
          invalidateKeys: INVALIDATE_SCOPES.dictionaryTypes,
          onSuccess: () => onOpenChange(false),
        },
      );
      return;
    }

    await action.run(
      (api) =>
        api.POST("/api/dictionaries", {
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
        invalidateKeys: INVALIDATE_SCOPES.dictionaryTypes,
        onSuccess: () => onOpenChange(false),
      },
    );
  };

  return (
    <FormDialog
      description={
        <>
          字典编码作为全系统唯一标识（如 <code>sys_common_status</code>），创建后不可修改。
        </>
      }
      onOpenChange={onOpenChange}
      onSubmit={handleSubmit}
      open={open}
      pending={action.pending}
      submitLabel="保存字典"
      title={editing ? `编辑字典：${editing.name}` : "新增字典"}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label className="block text-sm font-medium" htmlFor="dict-type-code">
            字典编码
          </label>
          <Input
            className="font-mono"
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
          <Input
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
        <Select<"active" | "disabled">
          items={STATUS_SELECT_ITEMS}
          onValueChange={(next) => {
            if (next === "active" || next === "disabled") {
              setStatus(next);
            }
          }}
          value={status}
        >
          <SelectTrigger className="w-full" id="dict-type-status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_SELECT_ITEMS.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1.5">
        <label className="block text-sm font-medium" htmlFor="dict-type-remark">
          备注
        </label>
        <Textarea
          className="min-h-20 px-3 py-2"
          id="dict-type-remark"
          onChange={(event) => setRemark(event.target.value)}
          placeholder="可选：说明该字典的使用场景"
          value={remark}
        />
      </div>
    </FormDialog>
  );
}

export interface DictItemFormDialogProps {
  open: boolean;
  dictType: DictTypeItem | null;
  editing: DictDataItem | null;
  onOpenChange: (open: boolean) => void;
}

export function DictItemFormDialog(props: DictItemFormDialogProps) {
  if (!props.open || !props.dictType) return null;
  return (
    <DictItemFormDialogBody
      dictType={props.dictType}
      editing={props.editing}
      key={`${props.dictType.id}-${props.editing?.id ?? "create"}`}
      onOpenChange={props.onOpenChange}
      open={props.open}
    />
  );
}

function DictItemFormDialogBody({
  open,
  dictType,
  editing,
  onOpenChange,
}: {
  open: boolean;
  dictType: DictTypeItem;
  editing: DictDataItem | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [label, setLabel] = useState(editing?.label ?? "");
  const [value, setValue] = useState(editing?.value ?? "");
  const [tagVariant, setTagVariant] = useState<DictTagVariant>(editing?.tagVariant ?? "default");
  const sortOrder = useSyncedNumberInput(editing?.sortOrder ?? 0);
  const [isDefault, setIsDefault] = useState(editing?.isDefault ?? false);
  const [status, setStatus] = useState<"active" | "disabled">(editing?.status ?? "active");
  const [remark, setRemark] = useState(editing?.remark ?? "");
  const action = useApiAction();

  const handleSubmit = async () => {
    const parsedSort = normalizeSortOrder(sortOrder.latestRef.current, DICT_ITEM_SORT_ORDER_MAX);
    if (editing) {
      await action.run(
        (api) =>
          api.PATCH("/api/dictionaries/{typeId}/items/{itemId}", {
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
          successMessage: "字典项已更新，前端字典缓存已同步刷新",
          invalidateKeys: INVALIDATE_SCOPES.dictionaryItems,
          onSuccess: () => onOpenChange(false),
        },
      );
      return;
    }

    await action.run(
      (api) =>
        api.POST("/api/dictionaries/{typeId}/items", {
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
        invalidateKeys: INVALIDATE_SCOPES.dictionaryItems,
        onSuccess: () => onOpenChange(false),
      },
    );
  };

  return (
    <FormDialog
      description={
        <>
          所属字典：{dictType.name}（<code>{dictType.code}</code>）。标签样式仅限语义化枚举值。
        </>
      }
      onOpenChange={onOpenChange}
      onSubmit={handleSubmit}
      open={open}
      pending={action.pending}
      submitLabel="保存字典项"
      title={editing ? `编辑字典项：${editing.label}` : "新增字典项"}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label className="block text-sm font-medium" htmlFor="dict-item-label">
            显示标签
          </label>
          <Input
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
          <Input
            className="font-mono"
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
          <Select<DictTagVariant>
            items={TAG_VARIANT_SELECT_ITEMS}
            onValueChange={(next) => {
              if (next) setTagVariant(next);
            }}
            value={tagVariant}
          >
            <SelectTrigger className="w-full" id="dict-item-variant">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TAG_VARIANT_SELECT_ITEMS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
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
          <NumberInput
            controls="stacked"
            format={INTEGER_NUMBER_FORMAT}
            inputId="dict-item-sort"
            max={DICT_ITEM_SORT_ORDER_MAX}
            min={0}
            onValueChange={sortOrder.onValueChange}
            smallStep={1}
            value={sortOrder.value}
          />
        </div>
        <div className="space-y-1.5">
          <label className="block text-sm font-medium" htmlFor="dict-item-status">
            状态
          </label>
          <Select<"active" | "disabled">
            items={STATUS_SELECT_ITEMS}
            onValueChange={(next) => {
              if (next === "active" || next === "disabled") {
                setStatus(next);
              }
            }}
            value={status}
          >
            <SelectTrigger className="w-full" id="dict-item-status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_SELECT_ITEMS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-end pb-2">
          <label
            className="flex cursor-pointer items-center gap-2 text-sm"
            htmlFor="dict-item-default"
          >
            <Checkbox
              checked={isDefault}
              id="dict-item-default"
              onCheckedChange={(checked) => setIsDefault(checked === true)}
            />
            <span>设为默认项</span>
          </label>
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="block text-sm font-medium" htmlFor="dict-item-remark">
          备注
        </label>
        <Input
          id="dict-item-remark"
          onChange={(event) => setRemark(event.target.value)}
          placeholder="可选备注"
          value={remark}
        />
      </div>
    </FormDialog>
  );
}
