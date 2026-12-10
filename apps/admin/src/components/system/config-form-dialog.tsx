import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
import { validationMessage } from "@workspace/shared";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { Textarea } from "@workspace/ui/components/textarea";
import { useTranslations } from "use-intl";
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
  const tSystem = useTranslations("system");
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
            fallbackError: tSystem("configs.updateFailed"),
            successMessage: tSystem("configs.updated"),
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
          fallbackError: tSystem("configs.createFailed"),
          successMessage: tSystem("configs.created"),
          invalidateKeys: INVALIDATE_SCOPES.configs,
          onSuccess: () => onOpenChange(false),
        },
      );
    },
  });

  return (
    <FormDialog
      description={
        isLockedBuiltin ? tSystem("configs.editBuiltinHelp") : tSystem("configs.editHelp")
      }
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitLabel={tSystem("common.save")}
      title={editing ? tSystem("configs.edit") : tSystem("configs.createDialog")}
    >
      <form.Field name="configKey">
        {(field) => (
          <TextFormField
            field={field}
            label={tSystem("configs.keyLabel")}
            labelClassName="text-xs"
            required
            className="font-mono text-xs disabled:bg-muted/50 disabled:text-muted-foreground"
            disabled={isLockedBuiltin}
            id="cfg-key"
            maxLength={100}
            placeholder={tSystem("configs.keyExample")}
          />
        )}
      </form.Field>

      <form.Field name="name">
        {(field) => (
          <TextFormField
            field={field}
            label={tSystem("configs.name")}
            labelClassName="text-xs"
            required
            className="text-xs"
            id="cfg-name"
            placeholder={tSystem("configs.nameExample")}
          />
        )}
      </form.Field>

      <form.Field name="configValue">
        {(field) => (
          <TextFormField
            field={field}
            label={tSystem("configs.valueLabel")}
            labelClassName="text-xs"
            control={Textarea}
            className="min-h-24 p-2.5 font-mono text-xs"
            id="cfg-value"
            maxLength={4000}
            placeholder={tSystem("configs.valuePlaceholder")}
          />
        )}
      </form.Field>

      <form.Field name="isBuiltin">
        {(field) => (
          <div className="flex items-center justify-between rounded-lg border bg-muted/20 px-3 py-2.5">
            <div>
              <p className="text-xs font-medium">{tSystem("configs.builtInLabel")}</p>
              <p className="text-[11px] text-muted-foreground">
                {isLockedBuiltin
                  ? tSystem("configs.lockedHelp")
                  : tSystem("configs.markBuiltInHelp")}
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
              {tSystem("common.builtIn")}
            </label>
          </div>
        )}
      </form.Field>

      <form.Field name="remark">
        {(field) => (
          <TextFormField
            field={field}
            label={tSystem("common.notes")}
            labelClassName="text-xs"
            control={Textarea}
            className="min-h-16 p-2.5 text-xs"
            id="cfg-remark"
            maxLength={500}
            placeholder={tSystem("configs.notesPlaceholder")}
          />
        )}
      </form.Field>
    </FormDialog>
  );
}
