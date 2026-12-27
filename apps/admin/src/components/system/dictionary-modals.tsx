import type { ApiComponents } from "@tenson/api-client";
import {
  createDictCodeSchema,
  dictNameFieldSchema,
  dictItemTextFields,
  dictTranslationFields,
  DICT_ITEM_SORT_ORDER_MAX,
  DICT_CODES,
  DICT_TAG_VARIANT_VALUES,
  type DictTagVariant,
  remarkFieldSchema,
} from "@tenson/shared";
import { ENTITY_TRANSLATION_LOCALES } from "@tenson/shared/i18n";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Checkbox } from "@tenson/ui/components/checkbox";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api/api-action";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { getDictionaryText } from "../../lib/table/dict";
import { INTEGER_NUMBER_FORMAT, normalizeSortOrder } from "../../lib/table/sort-order";
import { formValidation, useAdminForm, useDialogFormAction } from "../form/admin-form";

export type DictTypeItem = ApiComponents["schemas"]["DictTypeItem"];
export type DictDataItem = ApiComponents["schemas"]["DictDataItem"];

const TAG_VARIANT_LABEL_KEYS = {
  default: "dictionaries.tagDefault",
  secondary: "dictionaries.tagSecondary",
  success: "dictionaries.tagSuccess",
  warning: "dictionaries.tagWarning",
  destructive: "dictionaries.tagDestructive",
  info: "dictionaries.tagInfo",
} as const satisfies Record<DictTagVariant, string>;

const STATUS_OPTIONS = [
  { value: "active", labelKey: "common.enabled" },
  { value: "disabled", labelKey: "common.disabled" },
] as const;

const translationsSchema = z.object(dictTranslationFields);
type DictionaryTranslations = ApiComponents["schemas"]["DictionaryTranslations"];

function translationDefaults(translations?: DictionaryTranslations) {
  return {
    "en-US": translations?.["en-US"] ?? "",
    "ja-JP": translations?.["ja-JP"] ?? "",
  };
}

// Send only edited Locales so a save preserves translations updated by another User.
function changedTranslations(
  values: z.infer<typeof translationsSchema>,
  existing?: DictionaryTranslations,
): DictionaryTranslations {
  return Object.fromEntries(
    ENTITY_TRANSLATION_LOCALES.map((locale) => [locale, values[locale].trim()] as const).filter(
      ([locale, text]) => text !== (existing?.[locale] ?? ""),
    ),
  );
}

const dictFormFields = {
  status: z.enum(["active", "disabled"]),
  remark: remarkFieldSchema,
};

const dictTypeSchema = z.object({
  code: createDictCodeSchema("validation.dictionaryCodeStart"),
  name: dictNameFieldSchema,
  translations: translationsSchema,
  ...dictFormFields,
});

const dictItemSchema = z.object({
  ...dictItemTextFields,
  translations: translationsSchema,
  tagVariant: z.enum(DICT_TAG_VARIANT_VALUES),
  sortOrder: z.number().nullable(),
  isDefault: z.boolean(),
  ...dictFormFields,
});

export interface DictTypeFormDialogProps {
  open: boolean;
  editing: DictTypeItem | null;
  onCreated?: (created: DictTypeItem) => void;
  onOpenChange: (open: boolean) => void;
}

export function DictTypeFormDialog(props: DictTypeFormDialogProps) {
  if (!props.open) return null;
  return <DictTypeFormDialogBody {...props} key={props.editing?.id ?? "create"} />;
}

function DictTypeFormDialogBody({
  open,
  editing,
  onCreated,
  onOpenChange,
}: DictTypeFormDialogProps) {
  const tSystem = useTranslations("system");
  const action = useApiAction();
  const locale = useLocale();
  const tTranslations = useTranslations("dictionaryTranslations");

  const form = useAdminForm({
    defaultValues: {
      code: editing?.code ?? "",
      name: editing?.name ?? "",
      translations: translationDefaults(editing?.translations),
      status: editing?.status ?? "active",
      remark: editing?.remark ?? "",
    },
    ...formValidation(dictTypeSchema),
    onSubmit: async ({ value, formApi }) => {
      const body = {
        name: value.name.trim(),
        translations: changedTranslations(value.translations, editing?.translations),
        status: value.status,
        remark: value.remark.trim() || null,
      };
      if (editing) {
        await action.run(
          (api) =>
            api.PATCH("/api/dictionaries/{id}", {
              params: { path: { id: editing.id } },
              body,
            }),
          {
            fallbackError: tSystem("dictionaries.updateFailed"),
            successMessage: tSystem("dictionaries.updated"),
            invalidateKeys: INVALIDATE_SCOPES.dictionaryTypes,
            onSuccess: () => onOpenChange(false),
          },
        );
        return;
      }

      await action.run(
        (api) =>
          api.POST("/api/dictionaries", {
            body: { code: value.code.trim().toLowerCase(), ...body },
          }),
        {
          fallbackError: tSystem("dictionaries.createFailed"),
          successMessage: tSystem("dictionaries.created"),
          invalidateKeys: INVALIDATE_SCOPES.dictionaryTypes,
          onSuccess: (created) => {
            // 选中新字典会触发路由守卫，弹窗卸载前就要将已保存的表单标记为未修改。
            formApi.reset(value);
            onOpenChange(false);
            if (created) onCreated?.(created);
          },
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        description={tSystem.rich("dictionaries.codeHelp", {
          value: DICT_CODES.COMMON_STATUS,
          code: (chunks) => <code>{chunks}</code>,
        })}
        onOpenChange={onOpenChange}
        open={open}
        submitLabel={tSystem("dictionaries.save")}
        title={
          editing
            ? tSystem("dictionaries.editTitle", {
                name: getDictionaryText(editing.name, editing.translations, locale),
              })
            : tSystem("dictionaries.create")
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <form.AppField name="code">
            {(field) => (
              <field.Text
                label={tSystem("dictionaries.code")}
                required
                className="font-mono"
                disabled={Boolean(editing)}
                id="dict-type-code"
                maxLength={64}
                placeholder={tSystem("dictionaries.codeExample")}
              />
            )}
          </form.AppField>

          <form.AppField name="name">
            {(field) => (
              <field.Text
                label={tTranslations("defaultName")}
                required
                id="dict-type-name"
                maxLength={100}
                placeholder={tSystem("dictionaries.nameExample")}
              />
            )}
          </form.AppField>
        </div>

        <div className="space-y-2">
          <div className="grid gap-3 sm:grid-cols-2">
            {ENTITY_TRANSLATION_LOCALES.map((translationLocale) => (
              <form.AppField key={translationLocale} name={`translations.${translationLocale}`}>
                {(field) => (
                  <field.Text
                    id={`dict-type-translation-${translationLocale}`}
                    label={tTranslations(
                      translationLocale === "en-US" ? "englishName" : "japaneseName",
                    )}
                    maxLength={100}
                  />
                )}
              </form.AppField>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{tTranslations("optionalHint")}</p>
        </div>

        <form.AppField name="status">
          {(field) => (
            <field.Segmented
              id="dict-type-status"
              label={tSystem("common.status")}
              fullWidth
              items={STATUS_OPTIONS.map((item) => ({
                value: item.value,
                label: tSystem(item.labelKey),
              }))}
            />
          )}
        </form.AppField>

        <form.AppField name="remark">
          {(field) => (
            <field.Textarea
              label={tSystem("common.notes")}
              className="min-h-20 px-3 py-2"
              id="dict-type-remark"
              placeholder={tSystem("dictionaries.notesPlaceholder")}
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}

export interface DictItemFormDialogProps {
  open: boolean;
  dictType: DictTypeItem | null;
  missingValues?: readonly string[];
  editing: DictDataItem | null;
  onOpenChange: (open: boolean) => void;
}

export function DictItemFormDialog(props: DictItemFormDialogProps) {
  if (!props.open || !props.dictType) return null;
  return (
    <DictItemFormDialogBody
      {...props}
      dictType={props.dictType}
      key={`${props.dictType.id}-${props.editing?.id ?? "create"}`}
    />
  );
}

function DictItemFormDialogBody({
  open,
  dictType,
  missingValues,
  editing,
  onOpenChange,
}: DictItemFormDialogProps & { dictType: DictTypeItem }) {
  const tSystem = useTranslations("system");
  const tagVariantItems = DICT_TAG_VARIANT_VALUES.map((value) => ({
    value,
    label: tSystem(TAG_VARIANT_LABEL_KEYS[value]),
  }));
  const action = useDialogFormAction(() => onOpenChange(false));
  const locale = useLocale();
  const tTranslations = useTranslations("dictionaryTranslations");

  const defaultValues: z.input<typeof dictItemSchema> = {
    label: editing?.label ?? "",
    translations: translationDefaults(editing?.translations),
    value: editing?.value ?? missingValues?.[0] ?? "",
    tagVariant: editing?.tagVariant ?? "default",
    sortOrder: editing?.sortOrder ?? 0,
    isDefault: editing?.isDefault ?? false,
    status: editing?.status ?? "active",
    remark: editing?.remark ?? "",
  };
  const form = useAdminForm({
    defaultValues,
    ...formValidation(dictItemSchema),
    onSubmit: async ({ value }) => {
      const body = {
        label: value.label.trim(),
        translations: changedTranslations(value.translations, editing?.translations),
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
            fallbackError: tSystem("dictionaries.updateItemFailed"),
            successMessage: tSystem("dictionaries.itemUpdated"),
            invalidateKeys: INVALIDATE_SCOPES.dictionaryItems,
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
          fallbackError: tSystem("dictionaries.createItemFailed"),
          successMessage: tSystem("dictionaries.itemCreated"),
          invalidateKeys: INVALIDATE_SCOPES.dictionaryItems,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        description={tSystem.rich("dictionaries.itemDescription", {
          name: getDictionaryText(dictType.name, dictType.translations, locale),
          value: dictType.code,
          code: (chunks) => <code>{chunks}</code>,
        })}
        onOpenChange={onOpenChange}
        open={open}
        submitLabel={tSystem("dictionaries.saveItem")}
        title={
          editing
            ? tSystem("dictionaries.editItemTitle", {
                label: getDictionaryText(editing.label, editing.translations, locale),
              })
            : tSystem("dictionaries.createItem")
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <form.AppField name="label">
            {(field) => (
              <field.Text
                label={tTranslations("defaultLabel")}
                required
                id="dict-item-label"
                maxLength={100}
                placeholder={tSystem("dictionaries.labelExample")}
              />
            )}
          </form.AppField>

          <form.AppField name="value">
            {(field) =>
              missingValues && !editing ? (
                <field.Select
                  id="dict-item-value"
                  label={tSystem("dictionaries.value")}
                  items={missingValues.map((value) => ({ value, label: value }))}
                />
              ) : (
                <field.Text
                  disabled={Boolean(missingValues)}
                  label={tSystem("dictionaries.value")}
                  required
                  className="font-mono"
                  id="dict-item-value"
                  placeholder={tSystem("dictionaries.valueExample")}
                />
              )
            }
          </form.AppField>
        </div>

        <div className="space-y-2">
          <div className="grid gap-3 sm:grid-cols-2">
            {ENTITY_TRANSLATION_LOCALES.map((translationLocale) => (
              <form.AppField key={translationLocale} name={`translations.${translationLocale}`}>
                {(field) => (
                  <field.Text
                    id={`dict-item-translation-${translationLocale}`}
                    label={tTranslations(
                      translationLocale === "en-US" ? "englishLabel" : "japaneseLabel",
                    )}
                    maxLength={100}
                  />
                )}
              </form.AppField>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{tTranslations("optionalHint")}</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <form.AppField name="tagVariant">
            {(field) => (
              <field.Select
                id="dict-item-variant"
                label={tSystem("dictionaries.tagStyle")}
                items={tagVariantItems}
              />
            )}
          </form.AppField>

          <form.Subscribe
            selector={(state) => ({
              label: getDictionaryText(state.values.label, state.values.translations, locale),
              tagVariant: state.values.tagVariant,
            })}
          >
            {({ label, tagVariant }) => (
              <div className="space-y-1.5">
                <div className="text-sm font-medium">{tSystem("dictionaries.livePreview")}</div>
                <div className="flex h-9 items-center rounded-lg border bg-muted/30 px-3">
                  <DictBadge variant={tagVariant}>
                    {label.trim() || tSystem("dictionaries.previewSample")}
                  </DictBadge>
                </div>
              </div>
            )}
          </form.Subscribe>
        </div>

        <p className="text-xs text-muted-foreground">
          {tSystem(
            dictType.code === DICT_CODES.NOTICE_TYPE
              ? "dictionaries.noticeDefault"
              : "dictionaries.defaultHint",
          )}
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <form.AppField name="sortOrder">
            {(field) => (
              <field.Number
                label={tSystem("common.sortValue")}
                controls="stacked"
                format={INTEGER_NUMBER_FORMAT}
                id="dict-item-sort"
                max={DICT_ITEM_SORT_ORDER_MAX}
                min={0}
                smallStep={1}
              />
            )}
          </form.AppField>

          <form.AppField name="status">
            {(field) => (
              <field.Segmented
                id="dict-item-status"
                label={tSystem("common.status")}
                fullWidth
                items={STATUS_OPTIONS.map((item) => ({
                  value: item.value,
                  label: tSystem(item.labelKey),
                }))}
              />
            )}
          </form.AppField>

          <form.AppField name="isDefault">
            {(field) => (
              <field.Control id="dict-item-default" fieldClassName="justify-end pb-2">
                {(attrs) => (
                  <label
                    className="flex cursor-pointer items-center gap-2 text-sm"
                    htmlFor={attrs.id}
                  >
                    <Checkbox
                      {...attrs}
                      checked={field.state.value}
                      onCheckedChange={(checked) => field.handleChange(checked === true)}
                    />
                    <span>{tSystem("dictionaries.setDefault")}</span>
                  </label>
                )}
              </field.Control>
            )}
          </form.AppField>
        </div>

        <form.AppField name="remark">
          {(field) => (
            <field.Text
              label={tSystem("common.notes")}
              id="dict-item-remark"
              placeholder={tSystem("common.optionalNotes")}
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}
