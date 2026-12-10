import { type Database, schema } from "@workspace/db";
import { DEFAULT_LOCALE, type Locale } from "@workspace/shared/i18n";
import { and, asc, eq, inArray } from "drizzle-orm";

import { applyTranslations, listEntityTranslations } from "../translations/service";

export interface ExcelDictEntry {
  readonly value: string;
  readonly label: string;
  readonly labels?: Readonly<Record<Locale, string>>;
}

export type ReverseDictLookupResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly allowedLabels: readonly string[] };

export interface ExcelDictTranslator {
  toLabel: (dictCode: string, value: string | null | undefined) => string;
  toValue: (dictCode: string, labelOrValue: string) => ReverseDictLookupResult;
  getTemplateValues: (dictCode: string) => readonly string[];
}

/**
 * Pure bidirectional Dictionary translator for Excel export and import.
 */
export function createExcelDictTranslator(
  entriesByCode: Readonly<Record<string, readonly ExcelDictEntry[] | undefined>>,
  locale: Locale = DEFAULT_LOCALE,
): ExcelDictTranslator {
  const valueToLabelMap = new Map<string, Map<string, string>>();
  const labelToValueMap = new Map<string, Map<string, string | null>>();
  const codeValueSetMap = new Map<string, Map<string, string>>();
  const allowedLabelsMap = new Map<string, readonly string[]>();
  const templateValuesMap = new Map<string, readonly string[]>();

  for (const [rawCode, entries] of Object.entries(entriesByCode)) {
    if (!entries) continue;
    const dictCode = rawCode.trim().toLowerCase();
    const v2l = new Map<string, string>();
    const l2v = new Map<string, string | null>();
    const v2v = new Map<string, string>();
    const labels: string[] = [];
    const templateValues: string[] = [];

    for (const entry of entries) {
      const label = entry.labels?.[locale] ?? entry.label;
      v2l.set(entry.value, label);
      v2v.set(entry.value.trim().toLowerCase(), entry.value);
      labels.push(label);

      const localizedLabels = Object.values(entry.labels ?? { [DEFAULT_LOCALE]: entry.label });
      templateValues.push(Array.from(new Set([entry.value, ...localizedLabels])).join(" / "));
      for (const translated of localizedLabels) {
        const key = translated.trim().toLowerCase();
        const existing = l2v.get(key);
        // A label shared by distinct values is ambiguous, even across different Locales.
        if (key)
          l2v.set(key, existing === undefined || existing === entry.value ? entry.value : null);
      }
    }

    valueToLabelMap.set(dictCode, v2l);
    labelToValueMap.set(dictCode, l2v);
    codeValueSetMap.set(dictCode, v2v);
    allowedLabelsMap.set(dictCode, labels);
    templateValuesMap.set(dictCode, templateValues);
  }

  return {
    toLabel(dictCode: string, value: string | null | undefined): string {
      if (value === null || value === undefined) {
        return "";
      }
      const normalizedCode = dictCode.trim().toLowerCase();
      const strValue = String(value);
      return valueToLabelMap.get(normalizedCode)?.get(strValue) ?? strValue;
    },

    toValue(dictCode: string, labelOrValue: string): ReverseDictLookupResult {
      const normalizedCode = dictCode.trim().toLowerCase();
      const key = labelOrValue.trim().toLowerCase();
      if (key.length === 0) {
        return {
          ok: false,
          allowedLabels: allowedLabelsMap.get(normalizedCode) ?? [],
        };
      }

      const byCode = codeValueSetMap.get(normalizedCode)?.get(key);
      if (byCode !== undefined) {
        return { ok: true, value: byCode };
      }

      const byLabel = labelToValueMap.get(normalizedCode)?.get(key);
      if (typeof byLabel === "string") {
        return { ok: true, value: byLabel };
      }

      return {
        ok: false,
        allowedLabels: allowedLabelsMap.get(normalizedCode) ?? [],
      };
    },

    getTemplateValues(dictCode: string): readonly string[] {
      return templateValuesMap.get(dictCode.trim().toLowerCase()) ?? [];
    },
  };
}

/**
 * Loads active Dictionary Items and batches all Entity Translations for those records.
 */
export async function loadExcelDictTranslatorFromDb(
  db: Database,
  dictCodes: readonly string[],
  locale: Locale = DEFAULT_LOCALE,
): Promise<ExcelDictTranslator> {
  const uniqueCodes = Array.from(
    new Set(dictCodes.map((code) => code.trim().toLowerCase()).filter(Boolean)),
  );
  if (uniqueCodes.length === 0) {
    return createExcelDictTranslator({});
  }

  const rows = await db
    .select({
      id: schema.sysDictData.id,
      dictCode: schema.sysDictTypes.code,
      value: schema.sysDictData.value,
      label: schema.sysDictData.label,
    })
    .from(schema.sysDictTypes)
    .innerJoin(schema.sysDictData, eq(schema.sysDictData.dictTypeId, schema.sysDictTypes.id))
    .where(
      and(
        inArray(schema.sysDictTypes.code, uniqueCodes),
        eq(schema.sysDictTypes.status, "active"),
        eq(schema.sysDictData.status, "active"),
      ),
    )
    .orderBy(asc(schema.sysDictData.sortOrder), asc(schema.sysDictData.id));

  const translations = await listEntityTranslations(
    db,
    "dict_item",
    rows.map((row) => row.id),
  );
  const items = rows.map((row) => ({
    ...row,
    labels: applyTranslations(row.label, translations.get(String(row.id)), "label"),
  }));
  return createExcelDictTranslator(
    Object.groupBy(items, (item) => item.dictCode.toLowerCase()),
    locale,
  );
}
