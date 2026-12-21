import { useSelector } from "@tanstack/react-form";
import { useRouter } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import type { SettingDefinition, SettingGroup, SettingValue } from "@tenson/shared/settings";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import { Input } from "@tenson/ui/components/input";
import { NumberInput } from "@tenson/ui/components/number-input";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tenson/ui/components/select";
import { Switch } from "@tenson/ui/components/switch";
import { cn } from "@tenson/ui/lib/utils";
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

const SEGMENTED_ENUM_KEYS = new Set(["sys.branding.primaryColor", "sys.branding.radiusPreset"]);
const PRIMARY_COLOR_SWATCHES: Record<string, string> = {
  default: "bg-foreground",
  blue: "bg-blue-600 dark:bg-blue-500",
  emerald: "bg-emerald-600 dark:bg-emerald-500",
};
const GROUP_DESCRIPTION_KEYS = {
  general: "system.settings.groupDescriptions.general",
  branding: "system.settings.groupDescriptions.branding",
  security: "system.settings.groupDescriptions.security",
  retention: "system.settings.groupDescriptions.retention",
  limits: "system.settings.groupDescriptions.limits",
  agent: "system.settings.groupDescriptions.agent",
} as const;

type SectionTitleKey =
  | "system.settings.sections.brandingIdentity"
  | "system.settings.sections.brandingLogin"
  | "system.settings.sections.brandingTheme"
  | "system.settings.sections.securityPassword"
  | "system.settings.sections.securityMfa"
  | "system.settings.sections.retentionPeriods"
  | "system.settings.sections.retentionArchive";

interface GroupSectionPlan {
  id: string;
  titleKey: SectionTitleKey;
  keys: readonly string[];
}

const GROUP_SECTIONS: Record<string, readonly GroupSectionPlan[]> = {
  branding: [
    {
      id: "identity",
      titleKey: "system.settings.sections.brandingIdentity",
      keys: ["sys.branding.logoUrl", "sys.branding.faviconUrl", "sys.branding.footerCopyright"],
    },
    {
      id: "login",
      titleKey: "system.settings.sections.brandingLogin",
      keys: ["sys.branding.loginSubtitle", "sys.branding.loginBackgroundUrl"],
    },
    {
      id: "theme",
      titleKey: "system.settings.sections.brandingTheme",
      keys: ["sys.branding.primaryColor", "sys.branding.radiusPreset"],
    },
  ],
  security: [
    {
      id: "password",
      titleKey: "system.settings.sections.securityPassword",
      keys: [
        "sys.user.initPasswordMinLength",
        "sys.user.passwordRequireUppercase",
        "sys.user.passwordRequireLowercase",
        "sys.user.passwordRequireSymbol",
        "sys.user.passwordHistory",
        "sys.user.passwordExpiryDays",
      ],
    },
    {
      id: "mfa",
      titleKey: "system.settings.sections.securityMfa",
      keys: ["sys.security.mfaPolicy", "sys.security.mfaRequiredRoles"],
    },
  ],
  retention: [
    {
      id: "periods",
      titleKey: "system.settings.sections.retentionPeriods",
      keys: [
        "sys.export.retentionDays",
        "sys.log.auditRetentionDays",
        "sys.log.loginRetentionDays",
        "sys.log.jobRetentionDays",
      ],
    },
    {
      id: "archive",
      titleKey: "system.settings.sections.retentionArchive",
      keys: ["sys.log.coldArchiveEnabled", "sys.log.coldArchivePrefix"],
    },
  ],
};

interface IndexedSettingField extends SettingField {
  index: number;
}

function organizeFieldsIntoSections(
  groupId: string,
  fields: readonly SettingField[],
): Array<{ id: string; titleKey?: SectionTitleKey; entries: IndexedSettingField[] }> {
  const indexed: IndexedSettingField[] = fields.map((field, index) => ({ ...field, index }));
  if (!Object.hasOwn(GROUP_SECTIONS, groupId)) {
    return [{ id: "all", entries: indexed }];
  }
  const byKey = new Map(indexed.map((entry) => [entry.item.key, entry]));
  const assigned = new Set<string>();
  const sections: Array<{
    id: string;
    titleKey?: SectionTitleKey;
    entries: IndexedSettingField[];
  }> = [];
  for (const plan of GROUP_SECTIONS[groupId]!) {
    const entries: IndexedSettingField[] = [];
    for (const key of plan.keys) {
      const entry = byKey.get(key);
      if (entry) {
        entries.push(entry);
        assigned.add(key);
      }
    }
    if (entries.length > 0) {
      sections.push({ id: plan.id, titleKey: plan.titleKey, entries });
    }
  }
  const remainder = indexed.filter((entry) => !assigned.has(entry.item.key));
  if (remainder.length > 0) {
    sections.push({ id: "other", entries: remainder });
  }
  return sections;
}

function isSegmentedEnum(definition: SettingDefinition, item: SettingItem) {
  return !item.sensitive && definition.type === "enum" && SEGMENTED_ENUM_KEYS.has(definition.key);
}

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
      if (SEGMENTED_ENUM_KEYS.has(definition.key)) {
        const showSwatch = definition.key === "sys.branding.primaryColor";
        return (
          <SegmentedControl
            aria-describedby={attrs["aria-describedby"]}
            aria-invalid={attrs["aria-invalid"]}
            aria-labelledby={attrs["aria-labelledby"]}
            disabled={disabled}
            fullWidth
            id={attrs.id}
            onValueChange={(next) => {
              if (next) onChange(next);
            }}
            value={typeof current === "string" ? current : undefined}
          >
            <SegmentedControlIndicator />
            {items.map((option) => (
              <SegmentedControlItem key={option.value} value={option.value}>
                {showSwatch && Object.hasOwn(PRIMARY_COLOR_SWATCHES, option.value) ? (
                  <span
                    aria-hidden="true"
                    className={`size-2.5 shrink-0 rounded-full ${PRIMARY_COLOR_SWATCHES[option.value]}`}
                  />
                ) : null}
                <span>{option.label}</span>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        );
      }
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

  const draftValues = useSelector(form.store, (state) => state.values.values);
  const effectiveValue = (key: string): SettingValue | null | undefined => {
    const idx = fields.findIndex(({ item }) => item.key === key);
    if (idx === -1) return undefined;
    const draft = draftValues[idx];
    return draft === undefined ? fields[idx]!.item.value : draft;
  };
  const isSubordinateInactive = (key: string) => {
    if (key === "sys.security.mfaRequiredRoles") {
      return effectiveValue("sys.security.mfaPolicy") !== "required_roles";
    }
    if (key === "sys.log.coldArchivePrefix") {
      return effectiveValue("sys.log.coldArchiveEnabled") !== true;
    }
    return false;
  };

  const descriptionKey = Object.hasOwn(GROUP_DESCRIPTION_KEYS, group.id)
    ? GROUP_DESCRIPTION_KEYS[group.id as keyof typeof GROUP_DESCRIPTION_KEYS]
    : null;
  const modifiedCount = fields.filter(({ item }) => item.source === "config").length;
  const invalidCount = fields.filter(({ item }) => item.source === "invalid").length;
  const sections = organizeFieldsIntoSections(group.id, fields);

  return (
    <form.AppForm>
      <form.Form className="max-w-3xl" blocked={!canUpdate || pending} protectUnsaved>
        <div className="overflow-hidden rounded-xl border bg-card shadow-2xs">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4 sm:px-6">
            <div className="min-w-0 space-y-1">
              <h2 className="text-base font-semibold tracking-tight text-foreground">
                {t(group.labelKey as Parameters<typeof t>[0])}
              </h2>
              {descriptionKey ? (
                <p className="text-sm text-muted-foreground">{t(descriptionKey)}</p>
              ) : null}
            </div>
            {invalidCount > 0 || modifiedCount > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {invalidCount > 0 ? (
                  <Badge variant="destructive">
                    {t("system.settings.invalidCount", { count: invalidCount })}
                  </Badge>
                ) : null}
                {modifiedCount > 0 ? (
                  <Badge variant="secondary">
                    {t("system.settings.modifiedCount", { count: modifiedCount })}
                  </Badge>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="divide-y divide-border/70">
            {sections.map((section) => (
              <div key={section.id} className="divide-y divide-border/70">
                {section.titleKey ? (
                  <div className="bg-muted/30 px-5 py-2 sm:px-6">
                    <h3 className="text-xs font-medium text-muted-foreground">
                      {t(section.titleKey)}
                    </h3>
                  </div>
                ) : null}
                {section.entries.map(({ definition, item, index }) => {
                  const isBoolean = !item.sensitive && definition.type === "boolean";
                  const isSegmented = isSegmentedEnum(definition, item);
                  const showStatusBadge = item.source !== "default";
                  const showResetItem = canUpdate && fields.length > 1 && item.source !== "default";
                  const dimmed = isSubordinateInactive(item.key);
                  const meta =
                    item.source === "invalid" || item.updatedByName ? (
                      <div className="space-y-1.5 pt-0.5">
                        {item.source === "invalid" ? (
                          <div className="space-y-1 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                            {canUpdate ? (
                              <p className="font-medium">{t("system.settings.invalidHelp")}</p>
                            ) : null}
                            {!item.sensitive && item.invalidRawValue !== undefined ? (
                              <dl className="flex flex-wrap items-baseline gap-x-1.5 text-destructive/85">
                                <dt>{t("system.settings.invalidValue")}</dt>
                                <dd>
                                  <code className="rounded bg-destructive/10 px-1 py-0.5 font-mono wrap-anywhere">
                                    {item.invalidRawValue}
                                  </code>
                                </dd>
                              </dl>
                            ) : null}
                          </div>
                        ) : null}
                        {item.updatedByName ? (
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground/80">
                            <span>
                              {t("system.configs.updatedBy", { name: item.updatedByName })}
                            </span>
                            {item.updatedByArchived ? (
                              <Badge variant="secondary">{t("system.common.archivedUser")}</Badge>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null;

                  return (
                    <div
                      key={item.key}
                      className={cn(
                        "px-5 py-4 transition-opacity sm:px-6 sm:py-5",
                        dimmed && "opacity-60",
                      )}
                    >
                      <form.AppField name={`values[${index}]`}>
                        {(field) => (
                          <field.Control
                            description={t(definition.descriptionKey as Parameters<typeof t>[0])}
                            descriptionClassName="text-xs leading-relaxed"
                            group={isSegmented}
                            horizontal={isBoolean}
                            id={`setting-${item.key}`}
                            label={t(definition.labelKey as Parameters<typeof t>[0])}
                            labelAction={
                              showStatusBadge || showResetItem ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {showStatusBadge ? (
                                    <Badge
                                      variant={
                                        item.source === "invalid" ? "destructive" : "secondary"
                                      }
                                    >
                                      {t(`system.settings.source.${item.source}`)}
                                    </Badge>
                                  ) : null}
                                  {showResetItem ? (
                                    <Button
                                      aria-label={t("system.settings.resetItemLabel", {
                                        name: t(definition.labelKey as Parameters<typeof t>[0]),
                                      })}
                                      className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground"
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
                              ) : undefined
                            }
                            layout={isBoolean ? "stacked" : "split"}
                            meta={meta}
                            required={
                              !item.sensitive &&
                              (definition.type === "integer" ||
                                (definition.type === "string" &&
                                  !definition.schema.safeParse("").success))
                            }
                          >
                            {(attrs) => (
                              <SettingControl
                                attrs={attrs}
                                definition={definition}
                                disabled={!canUpdate || pending}
                                item={item}
                                onChange={(value) =>
                                  field.handleChange(
                                    hasSettingDraft(item, value) ? value : undefined,
                                  )
                                }
                                value={field.state.value}
                              />
                            )}
                          </field.Control>
                        )}
                      </form.AppField>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {canUpdate ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/25 px-5 py-3.5 sm:px-6">
              <Button
                className="text-muted-foreground hover:text-foreground"
                disabled={pending || fields.every(({ item }) => item.source === "default")}
                onClick={() => resetConfirm.request(group)}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("system.settings.resetGroup")}
              </Button>
              <form.Subscribe
                selector={({ values, isSubmitting }) => ({
                  edited: fields.some(({ item }, index) =>
                    hasSettingDraft(item, values.values[index]),
                  ),
                  isSubmitting,
                })}
              >
                {({ edited, isSubmitting }) => (
                  <div className="flex items-center gap-3">
                    {edited ? (
                      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
                        {t("system.settings.unsavedChanges")}
                      </span>
                    ) : null}
                    <Button disabled={pending || !edited} type="submit">
                      {t(isSubmitting ? "system.settings.saving" : "system.common.save")}
                    </Button>
                  </div>
                )}
              </form.Subscribe>
            </div>
          ) : null}
        </div>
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
