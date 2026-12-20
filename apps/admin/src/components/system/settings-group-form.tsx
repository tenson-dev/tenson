import { useRouter } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import type { SettingDefinition, SettingGroup, SettingValue } from "@tenson/shared/settings";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import { Input } from "@tenson/ui/components/input";
import { NumberInput } from "@tenson/ui/components/number-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tenson/ui/components/select";
import { Switch } from "@tenson/ui/components/switch";
import { useTranslations } from "use-intl";
import type { $ZodIssue } from "zod/v4/core";

import { useApiAction } from "../../lib/api-action";
import { useConfirmAction } from "../../lib/confirm-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { formValidation, useAdminForm } from "../admin-form";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { TimeZoneCombobox } from "../time-zone-combobox";

type SettingItem = ApiComponents["schemas"]["SystemSettingItem"];
type DraftValue = SettingValue | null | undefined;
type SettingsDraft = { values: DraftValue[] };
type SettingField = { definition: SettingDefinition; item: SettingItem };
type InputAttributes = Pick<
  React.ComponentProps<"input">,
  "id" | "aria-invalid" | "aria-labelledby" | "aria-describedby"
>;

function hasSettingDraft(item: SettingItem, value: DraftValue): value is SettingValue | null {
  // An untouched invalid field and a blank sensitive field must never join a partial patch.
  return value !== undefined && (!item.sensitive || value !== "") && value !== item.value;
}

function parseDraft(fields: readonly SettingField[], { values }: SettingsDraft) {
  const patch: Record<string, SettingValue> = {};
  const errors: Partial<Record<`values[${number}]`, $ZodIssue[]>> = {};
  for (const [index, { definition, item }] of fields.entries()) {
    const value = values[index];
    if (!hasSettingDraft(item, value)) continue;
    const result =
      item.sensitive && typeof value === "string"
        ? definition.parseStored(value)
        : definition.schema.safeParse(value);
    if (!result.success) {
      errors[`values[${index}]`] = result.error.issues;
    } else if (result.data !== item.value) {
      patch[definition.key] = result.data;
    }
  }
  return { patch, errors };
}

function SettingControl({
  attrs,
  definition,
  disabled,
  item,
  onChange,
  value,
}: {
  attrs: InputAttributes;
  definition: SettingDefinition;
  disabled: boolean;
  item: SettingItem;
  onChange: (value: DraftValue) => void;
  value: DraftValue;
}) {
  const t = useTranslations();

  if (item.sensitive) {
    return (
      <Input
        {...attrs}
        autoComplete="new-password"
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t(
          item.configured
            ? "system.settings.sensitiveConfigured"
            : "system.settings.sensitiveEmpty",
        )}
        type="password"
        value={typeof value === "string" ? value : ""}
      />
    );
  }

  const current = value === undefined ? item.value : value;
  switch (definition.type) {
    case "integer": {
      const { id, ...inputAttrs } = attrs;
      return (
        <NumberInput
          {...inputAttrs}
          disabled={disabled}
          inputId={id}
          onValueChange={onChange}
          step={1}
          value={typeof current === "number" ? current : null}
        />
      );
    }
    case "boolean":
      return (
        <Switch
          {...attrs}
          checked={current === true}
          disabled={disabled}
          onCheckedChange={(next) => onChange(next)}
        />
      );
    case "enum": {
      const items = definition.options.map(({ value, labelKey }) => ({
        value,
        label: labelKey ? t(labelKey as Parameters<typeof t>[0]) : value,
      }));
      return (
        <Select<string>
          disabled={disabled}
          items={items}
          onValueChange={(next) => {
            if (next !== null) onChange(next);
          }}
          value={typeof current === "string" ? current : null}
        >
          <SelectTrigger {...attrs} className="w-full">
            <SelectValue placeholder={t("shell.chooseOption")} />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    case "string":
      if (definition.widget === "timezone") {
        return (
          <TimeZoneCombobox
            {...attrs}
            className="w-full"
            disabled={disabled}
            onValueChange={onChange}
            placeholder={t("shell.chooseOption")}
            value={typeof current === "string" ? current : null}
          />
        );
      }
      return (
        <Input
          {...attrs}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          value={typeof current === "string" ? current : ""}
        />
      );
  }
}

export function SettingsGroupForm({
  scope,
  canUpdate,
  group,
  items,
}: {
  scope: "system" | "agent";
  canUpdate: boolean;
  group: SettingGroup;
  items: readonly SettingItem[];
}) {
  const t = useTranslations();
  const router = useRouter();
  const messages = useTranslations(`${scope}.settings`);
  const savePath = scope === "agent" ? "/api/agents/settings/{group}" : "/api/settings/{group}";
  const resetPath =
    scope === "agent" ? "/api/agents/settings/{group}/reset" : "/api/settings/{group}/reset";
  const invalidateKeys = INVALIDATE_SCOPES[`${scope}Settings`];
  const action = useApiAction();
  const resetConfirm = useConfirmAction<SettingGroup>();
  const pending = action.pending || resetConfirm.pending;
  const itemsByKey = new Map(items.map((item) => [item.key, item]));
  const fields = group.settings.flatMap((definition) => {
    const item = itemsByKey.get(definition.key);
    return item ? [{ definition, item }] : [];
  });
  const emptyDraft: SettingsDraft = { values: fields.map(() => undefined) };

  const form = useAdminForm({
    defaultValues: emptyDraft,
    ...formValidation(({ value }: { value: SettingsDraft }) => ({
      fields: parseDraft(fields, value).errors,
    })),
    onSubmit: async ({ value, formApi }) => {
      if (!canUpdate) return;
      const { patch, errors } = parseDraft(fields, value);
      if (Object.keys(errors).length > 0) return;
      if (Object.keys(patch).length === 0) {
        formApi.reset();
        return;
      }

      await action.run(
        (api) =>
          api.PATCH(savePath, {
            params: { path: { group: group.id } },
            body: patch,
          }),
        {
          fallbackError: messages("saveFailed"),
          successMessage: messages("saved"),
          invalidateKeys,
          onSuccess: async () => {
            formApi.reset();
            if (scope === "system") await router.invalidate();
          },
        },
      );
    },
  });

  function resetOptions(clearDraft: () => void) {
    return {
      fallbackError: t("system.settings.resetFailed"),
      successMessage: t("system.settings.resetDone"),
      invalidateKeys,
      onSuccess: async () => {
        clearDraft();
        if (scope === "system") await router.invalidate();
      },
    };
  }

  return (
    <form.AppForm>
      <form.Form className="max-w-2xl space-y-5" blocked={!canUpdate || pending} protectUnsaved>
        <div className="divide-y rounded-xl border bg-card">
          {fields.map(({ definition, item }, index) => (
            <div key={item.key} className="space-y-2 p-4 sm:p-5">
              <form.AppField name={`values[${index}]`}>
                {(field) => (
                  <field.Control
                    id={`setting-${item.key}`}
                    label={t(definition.labelKey as Parameters<typeof t>[0])}
                    description={t(definition.descriptionKey as Parameters<typeof t>[0])}
                    labelAction={
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <Badge
                          variant={
                            item.source === "invalid"
                              ? "destructive"
                              : item.source === "config"
                                ? "secondary"
                                : "outline"
                          }
                        >
                          {t(`system.settings.source.${item.source}`)}
                        </Badge>
                        {canUpdate && fields.length > 1 && item.source !== "default" ? (
                          <Button
                            aria-label={t("system.settings.resetItemLabel", {
                              name: t(definition.labelKey as Parameters<typeof t>[0]),
                            })}
                            disabled={pending}
                            onClick={() =>
                              void action.run(
                                (api) =>
                                  api.POST(resetPath, {
                                    params: { path: { group: group.id } },
                                    body: { keys: [item.key] },
                                  }),
                                resetOptions(() => {
                                  // resetField preserves values when the form default is undefined.
                                  form.setFieldValue(field.name, undefined);
                                  form.resetField(field.name);
                                }),
                              )
                            }
                            size="xs"
                            type="button"
                            variant="ghost"
                          >
                            {t("system.settings.resetItem")}
                          </Button>
                        ) : null}
                      </div>
                    }
                    required={
                      !item.sensitive &&
                      (definition.type === "integer" ||
                        (definition.type === "string" && !definition.schema.safeParse("").success))
                    }
                  >
                    {(attrs) => (
                      <SettingControl
                        attrs={attrs}
                        definition={definition}
                        disabled={!canUpdate || pending}
                        item={item}
                        onChange={(value) =>
                          field.handleChange(hasSettingDraft(item, value) ? value : undefined)
                        }
                        value={field.state.value}
                      />
                    )}
                  </field.Control>
                )}
              </form.AppField>
              {item.source === "invalid" ? (
                <div className="space-y-1 text-xs text-destructive">
                  {canUpdate ? <p>{t("system.settings.invalidHelp")}</p> : null}
                  {!item.sensitive && item.invalidRawValue !== undefined ? (
                    <dl>
                      <dt>{t("system.settings.invalidValue")}</dt>
                      <dd>
                        <code className="wrap-anywhere">{item.invalidRawValue}</code>
                      </dd>
                    </dl>
                  ) : null}
                </div>
              ) : null}
              {item.updatedByName ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span>{t("system.configs.updatedBy", { name: item.updatedByName })}</span>
                  {item.updatedByArchived ? (
                    <Badge variant="secondary">{t("system.common.archivedUser")}</Badge>
                  ) : null}
                </div>
              ) : null}
            </div>
          ))}
        </div>
        {canUpdate ? (
          <div className="flex flex-wrap items-center gap-2">
            <form.Subscribe
              selector={({ values, isSubmitting }) => ({
                edited: fields.some(({ item }, index) =>
                  hasSettingDraft(item, values.values[index]),
                ),
                isSubmitting,
              })}
            >
              {({ edited, isSubmitting }) => (
                <Button disabled={pending || !edited} type="submit">
                  {t(isSubmitting ? "system.settings.saving" : "system.common.save")}
                </Button>
              )}
            </form.Subscribe>
            <Button
              disabled={pending || fields.every(({ item }) => item.source === "default")}
              onClick={() => resetConfirm.request(group)}
              type="button"
              variant="outline"
            >
              {t("system.settings.resetGroup")}
            </Button>
          </div>
        ) : null}
      </form.Form>
      <ConfirmActionDialog
        confirmText={t("system.settings.resetConfirm")}
        controller={resetConfirm}
        description={t("system.settings.resetGroupDescription")}
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.POST(resetPath, {
                params: { path: { group: target.id } },
              }),
            resetOptions(() => form.reset()),
          )
        }
        title={t("system.settings.resetGroupTitle")}
      />
    </form.AppForm>
  );
}
