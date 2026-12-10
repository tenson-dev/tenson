import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
import {
  DICT_CODES,
  DICT_TAG_VARIANT_VALUES,
  type DictTagVariant,
  validationMessage,
} from "@workspace/shared";
import { ENTITY_TRANSLATION_LOCALES } from "@workspace/shared/i18n";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { Field, FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { NumberInput } from "@workspace/ui/components/number-input";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Textarea } from "@workspace/ui/components/textarea";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import { getDictionaryText } from "../../lib/dict";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import {
  DICT_ITEM_SORT_ORDER_MAX,
  INTEGER_NUMBER_FORMAT,
  normalizeSortOrder,
} from "../../lib/sort-order";
import { FormDialog } from "../form-dialog";
import { TextFormField } from "../text-form-field";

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

const translationsSchema = z.object({
  "en-US": z.string().trim().max(100, validationMessage("validation.dictionaryTranslationMax")),
  "ja-JP": z.string().trim().max(100, validationMessage("validation.dictionaryTranslationMax")),
});

// Send only edited Locales so a save preserves translations updated by another User.
function changedTranslations(
  values: z.infer<typeof translationsSchema>,
  existing: ApiComponents["schemas"]["DictionaryTranslations"] | undefined,
): ApiComponents["schemas"]["DictionaryTranslations"] {
  return Object.fromEntries(
    ENTITY_TRANSLATION_LOCALES.map((locale) => [locale, values[locale].trim()] as const).filter(
      ([locale, text]) => text !== (existing?.[locale] ?? ""),
    ),
  );
}

const dictTypeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, validationMessage("validation.dictionaryCodeRange"))
    .max(64, validationMessage("validation.dictionaryCodeRange"))
    .regex(/^[a-z][a-z0-9_]*$/, validationMessage("validation.dictionaryCodeStart")),
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.dictionaryNameRequired"))
    .max(100, validationMessage("validation.dictionaryNameMax")),
  translations: translationsSchema,
  status: z.enum(["active", "disabled"]),
  remark: z.string().max(500, validationMessage("validation.remarkMax")),
});

const dictItemSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1, validationMessage("validation.dictionaryLabelRequired"))
    .max(100, validationMessage("validation.dictionaryLabelMax")),
  value: z
    .string()
    .trim()
    .min(1, validationMessage("validation.dictionaryValueRequired"))
    .max(100, validationMessage("validation.dictionaryValueMax")),
  translations: translationsSchema,
  tagVariant: z.enum(DICT_TAG_VARIANT_VALUES),
  sortOrder: z.number().nullable(),
  isDefault: z.boolean(),
  status: z.enum(["active", "disabled"]),
  remark: z.string().max(500, validationMessage("validation.remarkMax")),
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
  const tSystem = useTranslations("system");
  const action = useApiAction();
  const locale = useLocale();
  const tTranslations = useTranslations("dictionaryTranslations");

  const form = useForm({
    defaultValues: {
      code: editing?.code ?? "",
      name: editing?.name ?? "",
      translations: {
        "en-US": editing?.translations["en-US"] ?? "",
        "ja-JP": editing?.translations["ja-JP"] ?? "",
      },
      status: (editing?.status ?? "active") as "active" | "disabled",
      remark: editing?.remark ?? "",
    },
    validators: {
      onSubmit: dictTypeSchema,
    },
    onSubmit: async ({ value }) => {
      const translations = changedTranslations(value.translations, editing?.translations);
      if (editing) {
        await action.run(
          (api) =>
            api.PATCH("/api/dictionaries/{id}", {
              params: { path: { id: editing.id } },
              body: {
                name: value.name.trim(),
                translations,
                status: value.status,
                remark: value.remark.trim() || null,
              },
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
            body: {
              code: value.code.trim().toLowerCase(),
              name: value.name.trim(),
              translations,
              status: value.status,
              remark: value.remark.trim() || null,
            },
          }),
        {
          fallbackError: tSystem("dictionaries.createFailed"),
          successMessage: tSystem("dictionaries.created"),
          invalidateKeys: INVALIDATE_SCOPES.dictionaryTypes,
          onSuccess: () => onOpenChange(false),
        },
      );
    },
  });

  return (
    <FormDialog
      description={tSystem.rich("dictionaries.codeHelp", {
        value: DICT_CODES.COMMON_STATUS,
        code: (chunks) => <code>{chunks}</code>,
      })}
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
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
        <form.Field name="code">
          {(field) => (
            <TextFormField
              field={field}
              label={tSystem("dictionaries.code")}
              required
              className="font-mono"
              disabled={Boolean(editing)}
              id="dict-type-code"
              maxLength={64}
              placeholder={tSystem("dictionaries.codeExample")}
            />
          )}
        </form.Field>

        <form.Field name="name">
          {(field) => (
            <TextFormField
              field={field}
              label={tTranslations("defaultName")}
              required
              id="dict-type-name"
              maxLength={100}
              placeholder={tSystem("dictionaries.nameExample")}
            />
          )}
        </form.Field>
      </div>

      <div className="space-y-2">
        <div className="grid gap-3 sm:grid-cols-2">
          {ENTITY_TRANSLATION_LOCALES.map((translationLocale) => (
            <form.Field key={translationLocale} name={`translations.${translationLocale}`}>
              {(field) => (
                <TextFormField
                  field={field}
                  id={`dict-type-translation-${translationLocale}`}
                  label={tTranslations(
                    translationLocale === "en-US" ? "englishName" : "japaneseName",
                  )}
                  maxLength={100}
                />
              )}
            </form.Field>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{tTranslations("optionalHint")}</p>
      </div>

      <form.Field name="status">
        {(field) => (
          <Field className="gap-1.5">
            <FieldTitle id="dict-type-status-label">{tSystem("common.status")}</FieldTitle>
            <SegmentedControl<"active" | "disabled">
              aria-labelledby="dict-type-status-label"
              fullWidth
              onValueChange={(next) => {
                if (next) field.handleChange(next);
              }}
              value={field.state.value}
            >
              <SegmentedControlIndicator />
              {STATUS_OPTIONS.map((item) => (
                <SegmentedControlItem key={item.value} value={item.value}>
                  {tSystem(item.labelKey)}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </Field>
        )}
      </form.Field>

      <form.Field name="remark">
        {(field) => (
          <TextFormField
            field={field}
            label={tSystem("common.notes")}
            control={Textarea}
            className="min-h-20 px-3 py-2"
            id="dict-type-remark"
            placeholder={tSystem("dictionaries.notesPlaceholder")}
          />
        )}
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
  const tSystem = useTranslations("system");
  const tagVariantItems = DICT_TAG_VARIANT_VALUES.map((value) => ({
    value,
    label: tSystem(TAG_VARIANT_LABEL_KEYS[value]),
  }));
  const action = useApiAction();
  const locale = useLocale();
  const tTranslations = useTranslations("dictionaryTranslations");

  const form = useForm({
    defaultValues: {
      label: editing?.label ?? "",
      translations: {
        "en-US": editing?.translations["en-US"] ?? "",
        "ja-JP": editing?.translations["ja-JP"] ?? "",
      },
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
          fallbackError: tSystem("dictionaries.createItemFailed"),
          successMessage: tSystem("dictionaries.itemCreated"),
          invalidateKeys: INVALIDATE_SCOPES.dictionaryItems,
          onSuccess: () => onOpenChange(false),
        },
      );
    },
  });

  return (
    <FormDialog
      description={tSystem.rich("dictionaries.itemDescription", {
        name: getDictionaryText(dictType.name, dictType.translations, locale),
        value: dictType.code,
        code: (chunks) => <code>{chunks}</code>,
      })}
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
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
        <form.Field name="label">
          {(field) => (
            <TextFormField
              field={field}
              label={tTranslations("defaultLabel")}
              required
              id="dict-item-label"
              maxLength={100}
              placeholder={tSystem("dictionaries.labelExample")}
            />
          )}
        </form.Field>

        <form.Field name="value">
          {(field) => (
            <TextFormField
              field={field}
              label={tSystem("dictionaries.value")}
              required
              className="font-mono"
              id="dict-item-value"
              placeholder={tSystem("dictionaries.valueExample")}
            />
          )}
        </form.Field>
      </div>

      <div className="space-y-2">
        <div className="grid gap-3 sm:grid-cols-2">
          {ENTITY_TRANSLATION_LOCALES.map((translationLocale) => (
            <form.Field key={translationLocale} name={`translations.${translationLocale}`}>
              {(field) => (
                <TextFormField
                  field={field}
                  id={`dict-item-translation-${translationLocale}`}
                  label={tTranslations(
                    translationLocale === "en-US" ? "englishLabel" : "japaneseLabel",
                  )}
                  maxLength={100}
                />
              )}
            </form.Field>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{tTranslations("optionalHint")}</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="tagVariant">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel htmlFor="dict-item-variant">
                {tSystem("dictionaries.tagStyle")}
              </FieldLabel>
              <Select<DictTagVariant>
                items={tagVariantItems}
                onValueChange={(next) => {
                  if (next) field.handleChange(next);
                }}
                value={field.state.value}
              >
                <SelectTrigger className="w-full" id="dict-item-variant">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {tagVariantItems.map((item) => (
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

      <div className="grid gap-3 sm:grid-cols-3">
        <form.Field name="sortOrder">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel htmlFor="dict-item-sort">{tSystem("common.sortValue")}</FieldLabel>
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
              <FieldTitle id="dict-item-status-label">{tSystem("common.status")}</FieldTitle>
              <SegmentedControl<"active" | "disabled">
                aria-labelledby="dict-item-status-label"
                fullWidth
                onValueChange={(next) => {
                  if (next) field.handleChange(next);
                }}
                value={field.state.value}
              >
                <SegmentedControlIndicator />
                {STATUS_OPTIONS.map((item) => (
                  <SegmentedControlItem key={item.value} value={item.value}>
                    {tSystem(item.labelKey)}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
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
                <span>{tSystem("dictionaries.setDefault")}</span>
              </label>
            </div>
          )}
        </form.Field>
      </div>

      <form.Field name="remark">
        {(field) => (
          <TextFormField
            field={field}
            label={tSystem("common.notes")}
            id="dict-item-remark"
            placeholder={tSystem("common.optionalNotes")}
          />
        )}
      </form.Field>
    </FormDialog>
  );
}
