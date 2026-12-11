import type { ApiComponents } from "@workspace/api-client";
import { validationMessage } from "@workspace/shared";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { formValidation, useAdminForm, useDialogFormAction } from "../admin-form";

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
  const action = useDialogFormAction(() => onOpenChange(false));
  const isLockedBuiltin = !!editing && (editing.isBuiltin || editing.managedGroup !== null);
  const isSensitive = Boolean(editing?.isSensitive);

  const form = useAdminForm({
    defaultValues: {
      configKey: editing?.configKey ?? "",
      name: editing?.name ?? "",
      configValue: isSensitive ? "" : (editing?.configValue ?? ""),
      isBuiltin: editing?.isBuiltin ?? false,
      remark: editing?.remark ?? "",
    },
    ...formValidation(configFormSchema),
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
                // Omit untouched secrets so the redacted response never becomes a replacement.
                ...(!isSensitive || value.configValue ? { configValue: value.configValue } : {}),
                remark: value.remark.trim() || null,
              },
            }),
          {
            fallbackError: tSystem("configs.updateFailed"),
            successMessage: tSystem("configs.updated"),
            invalidateKeys: INVALIDATE_SCOPES.configs,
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
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        description={
          isLockedBuiltin ? tSystem("configs.editBuiltinHelp") : tSystem("configs.editHelp")
        }
        onOpenChange={onOpenChange}
        open={open}
        submitLabel={tSystem("common.save")}
        title={editing ? tSystem("configs.edit") : tSystem("configs.createDialog")}
      >
        <form.AppField name="configKey">
          {(field) => (
            <field.Text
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
        </form.AppField>

        <form.AppField name="name">
          {(field) => (
            <field.Text
              label={tSystem("configs.name")}
              labelClassName="text-xs"
              required
              className="text-xs"
              id="cfg-name"
              placeholder={tSystem("configs.nameExample")}
            />
          )}
        </form.AppField>

        <form.AppField name="configValue">
          {(field) =>
            isSensitive ? (
              <field.Password
                id="cfg-value"
                label={tSystem("configs.valueLabel")}
                labelClassName="text-xs"
                maxLength={4000}
                placeholder={tSystem("settings.sensitiveConfigured")}
              />
            ) : (
              <field.Textarea
                label={tSystem("configs.valueLabel")}
                labelClassName="text-xs"
                className="min-h-24 p-2.5 font-mono text-xs"
                id="cfg-value"
                maxLength={4000}
                placeholder={tSystem("configs.valuePlaceholder")}
              />
            )
          }
        </form.AppField>

        <form.AppField name="isBuiltin">
          {(field) => (
            <field.Control
              id="cfg-builtin"
              label={tSystem("configs.builtInLabel")}
              labelClassName="text-xs"
              description={
                isLockedBuiltin ? tSystem("configs.lockedHelp") : tSystem("configs.markBuiltInHelp")
              }
              descriptionClassName="text-[11px]"
              fieldClassName="justify-between rounded-lg border bg-muted/20 px-3 py-2.5"
              group
              horizontal
            >
              {(attrs) => (
                <label
                  className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium"
                  htmlFor={attrs.id}
                >
                  <Checkbox
                    {...attrs}
                    checked={field.state.value}
                    disabled={isLockedBuiltin}
                    onCheckedChange={(checked) => field.handleChange(checked === true)}
                  />
                  {tSystem("common.builtIn")}
                </label>
              )}
            </field.Control>
          )}
        </form.AppField>

        <form.AppField name="remark">
          {(field) => (
            <field.Textarea
              label={tSystem("common.notes")}
              labelClassName="text-xs"
              className="min-h-16 p-2.5 text-xs"
              id="cfg-remark"
              maxLength={500}
              placeholder={tSystem("configs.notesPlaceholder")}
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}
