import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
import { validationMessage } from "@workspace/shared";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { Textarea } from "@workspace/ui/components/textarea";
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { FormDialog } from "../form-dialog";
import { TextFormField } from "../text-form-field";

export type SystemConfigItem = ApiComponents["schemas"]["SystemConfigItem"];

const configFormSchema = z.object({
  configKey: z
    .string()
    .trim()
    .min(2, validationMessage("validation.configKeyRange"))
    .max(100, validationMessage("validation.configKeyRange"))
    .regex(/^[a-zA-Z][a-zA-Z0-9._-]*$/, validationMessage("validation.configKeyStart")),
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.configNameRequired"))
    .max(100, validationMessage("validation.configNameMax")),
  configValue: z.string().max(4000, validationMessage("validation.configValueMax")),
  isBuiltin: z.boolean(),
  remark: z.string().max(500, validationMessage("validation.remarkMax")),
});

export interface ConfigFormDialogProps {
  open: boolean;
  editing: SystemConfigItem | null;
  onOpenChange: (open: boolean) => void;
}

export function ConfigFormDialog(props: ConfigFormDialogProps) {
  if (!props.open) return null;
  return <ConfigFormDialogBody {...props} key={props.editing?.id ?? "create"} />;
}

function ConfigFormDialogBody({ open, editing, onOpenChange }: ConfigFormDialogProps) {
  const action = useApiAction();
  const isLockedBuiltin = Boolean(editing?.isBuiltin);

  const form = useForm({
    defaultValues: {
      configKey: editing?.configKey ?? "",
      name: editing?.name ?? "",
      configValue: editing?.configValue ?? "",
      isBuiltin: editing?.isBuiltin ?? false,
      remark: editing?.remark ?? "",
    },
    validators: {
      onSubmit: configFormSchema,
    },
    onSubmit: async ({ value }) => {
      if (editing) {
        await action.run(
          (api) =>
            api.PATCH("/api/configs/{id}", {
              params: { path: { id: editing.id } },
              body: {
                ...(isLockedBuiltin
                  ? {}
                  : { configKey: value.configKey.trim(), isBuiltin: value.isBuiltin }),
                name: value.name.trim(),
                configValue: value.configValue,
                remark: value.remark.trim() || null,
              },
            }),
          {
            fallbackError: "更新系统参数失败",
            successMessage: "系统参数已更新，缓存已同步刷新",
            invalidateKeys: INVALIDATE_SCOPES.configs,
            onSuccess: () => onOpenChange(false),
          },
        );
        return;
      }

      await action.run(
        (api) =>
          api.POST("/api/configs", {
            body: {
              configKey: value.configKey.trim(),
              name: value.name.trim(),
              configValue: value.configValue,
              isBuiltin: value.isBuiltin,
              remark: value.remark.trim() || null,
            },
          }),
        {
          fallbackError: "新增系统参数失败",
          successMessage: "系统参数创建成功",
          invalidateKeys: INVALIDATE_SCOPES.configs,
          onSuccess: () => onOpenChange(false),
        },
      );
    },
  });

  return (
    <FormDialog
      description={
        isLockedBuiltin
          ? "内置系统参数仅允许修改参数名称、参数值与备注，参数键和内置标识受保护不可变更。"
          : "维护运行期全局参数；提交后变更将即时生效。"
      }
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitLabel="保存"
      title={editing ? "编辑系统参数" : "新增系统参数"}
    >
      <form.Field name="configKey">
        {(field) => (
          <TextFormField
            field={field}
            label="参数键 (configKey)"
            labelClassName="text-xs"
            required
            className="font-mono text-xs disabled:bg-muted/50 disabled:text-muted-foreground"
            disabled={isLockedBuiltin}
            id="cfg-key"
            maxLength={100}
            placeholder="例如 sys.export.retentionDays"
          />
        )}
      </form.Field>

      <form.Field name="name">
        {(field) => (
          <TextFormField
            field={field}
            label="参数名称"
            labelClassName="text-xs"
            required
            className="text-xs"
            id="cfg-name"
            placeholder="例如 导出文件保留天数"
          />
        )}
      </form.Field>

      <form.Field name="configValue">
        {(field) => (
          <TextFormField
            field={field}
            label="参数值 (configValue)"
            labelClassName="text-xs"
            control={Textarea}
            className="min-h-24 p-2.5 font-mono text-xs"
            id="cfg-value"
            maxLength={4000}
            placeholder="输入参数配置值（文本、数字或 JSON 字符串，允许留空）"
          />
        )}
      </form.Field>

      <form.Field name="isBuiltin">
        {(field) => (
          <div className="flex items-center justify-between rounded-lg border bg-muted/20 px-3 py-2.5">
            <div>
              <p className="text-xs font-medium">系统内置参数</p>
              <p className="text-[11px] text-muted-foreground">
                {isLockedBuiltin
                  ? "当前参数为受保护内置项，不可取消内置标识或删除。"
                  : "开启后该参数将受到保护，禁止在后台删除或修改参数键。"}
              </p>
            </div>
            <label
              className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium"
              htmlFor="cfg-builtin"
            >
              <Checkbox
                checked={field.state.value}
                disabled={isLockedBuiltin}
                id="cfg-builtin"
                onCheckedChange={(checked) => field.handleChange(checked === true)}
              />
              内置
            </label>
          </div>
        )}
      </form.Field>

      <form.Field name="remark">
        {(field) => (
          <TextFormField
            field={field}
            label="备注"
            labelClassName="text-xs"
            control={Textarea}
            className="min-h-16 p-2.5 text-xs"
            id="cfg-remark"
            maxLength={500}
            placeholder="说明参数作用范围与默认值约束"
          />
        )}
      </form.Field>
    </FormDialog>
  );
}
