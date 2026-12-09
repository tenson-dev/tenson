import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
import { DICT_TAG_VARIANT_VALUES, type DictTagVariant } from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { Field, FieldError, FieldLabel } from "@workspace/ui/components/field";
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
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import { isFieldInvalid, toFieldErrors } from "../../lib/form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import {
  DICT_ITEM_SORT_ORDER_MAX,
  INTEGER_NUMBER_FORMAT,
  normalizeSortOrder,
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

const dictTypeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, "字典编码长度需在 2–64 个字符之间")
    .max(64, "字典编码长度需在 2–64 个字符之间")
    .regex(/^[a-z][a-z0-9_]*$/, "仅允许小写字母、数字和下划线，且须以字母开头"),
  name: z.string().trim().min(1, "请输入字典名称").max(100, "字典名称不能超过 100 个字符"),
  status: z.enum(["active", "disabled"]),
  remark: z.string().max(500, "备注不能超过 500 个字符"),
});

const dictItemSchema = z.object({
  label: z.string().trim().min(1, "请输入显示标签").max(100, "显示标签不能超过 100 个字符"),
  value: z.string().trim().min(1, "请输入字典值").max(100, "字典值不能超过 100 个字符"),
  tagVariant: z.enum(DICT_TAG_VARIANT_VALUES),
  sortOrder: z.number().nullable(),
  isDefault: z.boolean(),
  status: z.enum(["active", "disabled"]),
  remark: z.string().max(500, "备注不能超过 500 个字符"),
});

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
  const action = useApiAction();

  const form = useForm({
    defaultValues: {
      code: editing?.code ?? "",
      name: editing?.name ?? "",
      status: (editing?.status ?? "active") as "active" | "disabled",
      remark: editing?.remark ?? "",
    },
    validators: {
      onSubmit: dictTypeSchema,
    },
    onSubmit: async ({ value }) => {
      if (editing) {
        await action.run(
          (api) =>
            api.PATCH("/api/dictionaries/{id}", {
              params: { path: { id: editing.id } },
              body: {
                name: value.name.trim(),
                status: value.status,
                remark: value.remark.trim() || null,
              },
            }),
          {
            fallbackError: "更新字典失败",
            successMessage: "字典已更新，缓存已同步刷新",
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
              code: value.code.trim().toLowerCase(),
              name: value.name.trim(),
              status: value.status,
              remark: value.remark.trim() || null,
            },
          }),
        {
          fallbackError: "新增字典失败",
          successMessage: "字典创建成功",
          invalidateKeys: INVALIDATE_SCOPES.dictionaryTypes,
          onSuccess: () => onOpenChange(false),
        },
      );
    },
  });

  return (
    <FormDialog
      description={
        <>
          字典编码作为全系统唯一标识（如 <code>sys_common_status</code>），创建后不可修改。
        </>
      }
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitLabel="保存字典"
      title={editing ? `编辑字典：${editing.name}` : "新增字典"}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="code">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="dict-type-code" required>
                  字典编码
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  className="font-mono"
                  disabled={Boolean(editing)}
                  id="dict-type-code"
                  maxLength={64}
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如：order_status"
                  value={field.state.value}
                />
                {invalid ? (
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            );
          }}
        </form.Field>

        <form.Field name="name">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="dict-type-name" required>
                  字典名称
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  id="dict-type-name"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如：订单状态"
                  value={field.state.value}
                />
                {invalid ? (
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            );
          }}
        </form.Field>
      </div>

      <form.Field name="status">
        {(field) => (
          <Field className="gap-1.5">
            <FieldLabel htmlFor="dict-type-status" required>
              状态
            </FieldLabel>
            <Select<"active" | "disabled">
              items={STATUS_SELECT_ITEMS}
              onValueChange={(next) => {
                if (next === "active" || next === "disabled") {
                  field.handleChange(next);
                }
              }}
              value={field.state.value}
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
          </Field>
        )}
      </form.Field>

      <form.Field name="remark">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldLabel htmlFor="dict-type-remark">备注</FieldLabel>
              <Textarea
                aria-invalid={invalid || undefined}
                className="min-h-20 px-3 py-2"
                id="dict-type-remark"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder="可选：说明该字典的使用场景"
                value={field.state.value}
              />
              {invalid ? (
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>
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
  const action = useApiAction();

  const form = useForm({
    defaultValues: {
      label: editing?.label ?? "",
      value: editing?.value ?? "",
      tagVariant: (editing?.tagVariant ?? "default") as DictTagVariant,
      sortOrder: (editing?.sortOrder ?? 0) as number | null,
      isDefault: editing?.isDefault ?? false,
      status: (editing?.status ?? "active") as "active" | "disabled",
      remark: editing?.remark ?? "",
    },
    validators: {
      onSubmit: dictItemSchema,
    },
    onSubmit: async ({ value }) => {
      const body = {
        label: value.label.trim(),
        value: value.value.trim(),
        tagVariant: value.tagVariant,
        sortOrder: normalizeSortOrder(value.sortOrder, DICT_ITEM_SORT_ORDER_MAX),
        isDefault: value.isDefault,
        status: value.status,
        remark: value.remark.trim() || null,
      };

      if (editing) {
        await action.run(
          (api) =>
            api.PATCH("/api/dictionaries/{typeId}/items/{itemId}", {
              params: { path: { typeId: dictType.id, itemId: editing.id } },
              body,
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
            body,
          }),
        {
          fallbackError: "新增字典项失败",
          successMessage: "字典项创建成功",
          invalidateKeys: INVALIDATE_SCOPES.dictionaryItems,
          onSuccess: () => onOpenChange(false),
        },
      );
    },
  });

  return (
    <FormDialog
      description={
        <>
          所属字典：{dictType.name}（<code>{dictType.code}</code>）。标签样式仅限语义化枚举值。
        </>
      }
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitLabel="保存字典项"
      title={editing ? `编辑字典项：${editing.label}` : "新增字典项"}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="label">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="dict-item-label" required>
                  显示标签
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  id="dict-item-label"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如：正常"
                  value={field.state.value}
                />
                {invalid ? (
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            );
          }}
        </form.Field>

        <form.Field name="value">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="dict-item-value" required>
                  字典值
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  className="font-mono"
                  id="dict-item-value"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如：active"
                  value={field.state.value}
                />
                {invalid ? (
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            );
          }}
        </form.Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="tagVariant">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel htmlFor="dict-item-variant" required>
                标签样式
              </FieldLabel>
              <Select<DictTagVariant>
                items={TAG_VARIANT_SELECT_ITEMS}
                onValueChange={(next) => {
                  if (next) field.handleChange(next);
                }}
                value={field.state.value}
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
            </Field>
          )}
        </form.Field>

        <form.Subscribe
          selector={(state) => ({
            label: state.values.label,
            tagVariant: state.values.tagVariant,
          })}
        >
          {({ label, tagVariant }) => (
            <div className="space-y-1.5">
              <div className="text-sm font-medium">实时预览</div>
              <div className="flex h-9 items-center rounded-lg border bg-muted/30 px-3">
                <DictBadge variant={tagVariant}>{label.trim() || "示例标签"}</DictBadge>
              </div>
            </div>
          )}
        </form.Subscribe>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <form.Field name="sortOrder">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel htmlFor="dict-item-sort">排序值</FieldLabel>
              <NumberInput
                controls="stacked"
                format={INTEGER_NUMBER_FORMAT}
                inputId="dict-item-sort"
                max={DICT_ITEM_SORT_ORDER_MAX}
                min={0}
                onValueChange={(next) => field.handleChange(next)}
                smallStep={1}
                value={field.state.value}
              />
            </Field>
          )}
        </form.Field>

        <form.Field name="status">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel htmlFor="dict-item-status" required>
                状态
              </FieldLabel>
              <Select<"active" | "disabled">
                items={STATUS_SELECT_ITEMS}
                onValueChange={(next) => {
                  if (next === "active" || next === "disabled") {
                    field.handleChange(next);
                  }
                }}
                value={field.state.value}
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
            </Field>
          )}
        </form.Field>

        <form.Field name="isDefault">
          {(field) => (
            <div className="flex items-end pb-2">
              <label
                className="flex cursor-pointer items-center gap-2 text-sm"
                htmlFor="dict-item-default"
              >
                <Checkbox
                  checked={field.state.value}
                  id="dict-item-default"
                  onCheckedChange={(checked) => field.handleChange(checked === true)}
                />
                <span>设为默认项</span>
              </label>
            </div>
          )}
        </form.Field>
      </div>

      <form.Field name="remark">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldLabel htmlFor="dict-item-remark">备注</FieldLabel>
              <Input
                aria-invalid={invalid || undefined}
                id="dict-item-remark"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder="可选备注"
                value={field.state.value}
              />
              {invalid ? (
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>
    </FormDialog>
  );
}
