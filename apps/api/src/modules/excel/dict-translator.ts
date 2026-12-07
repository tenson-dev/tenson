import { type Database, schema } from "@workspace/db";
import { and, asc, eq, inArray } from "drizzle-orm";

export interface ExcelDictEntry {
  readonly value: string;
  readonly label: string;
}

export type ReverseDictLookupResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly allowedLabels: readonly string[] };

export interface ExcelDictTranslator {
  toLabel: (dictCode: string, value: string | null | undefined) => string;
  toValue: (dictCode: string, labelOrValue: string) => ReverseDictLookupResult;
  getAllowedLabels: (dictCode: string) => readonly string[];
}

/**
 * Pure bidirectional Dictionary translator (`code <-> Chinese label`) for Excel export and import.
 */
export function createExcelDictTranslator(
  entriesByCode: Readonly<Record<string, readonly ExcelDictEntry[]>>,
): ExcelDictTranslator {
  const valueToLabelMap = new Map<string, Map<string, string>>();
  const labelToValueMap = new Map<string, Map<string, string>>();
  const codeValueSetMap = new Map<string, Map<string, string>>();
  const allowedLabelsMap = new Map<string, readonly string[]>();

  for (const [rawCode, entries] of Object.entries(entriesByCode)) {
    const dictCode = rawCode.trim().toLowerCase();
    const v2l = new Map<string, string>();
    const l2v = new Map<string, string>();
    const v2v = new Map<string, string>();
    const labels: string[] = [];

    for (const entry of entries) {
      v2l.set(entry.value, entry.label);
      l2v.set(entry.label.trim().toLowerCase(), entry.value);
      v2v.set(entry.value.trim().toLowerCase(), entry.value);
      labels.push(entry.label);
    }

    valueToLabelMap.set(dictCode, v2l);
    labelToValueMap.set(dictCode, l2v);
    codeValueSetMap.set(dictCode, v2v);
    allowedLabelsMap.set(dictCode, labels);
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

      const byLabel = labelToValueMap.get(normalizedCode)?.get(key);
      if (byLabel !== undefined) {
        return { ok: true, value: byLabel };
      }

      const byCode = codeValueSetMap.get(normalizedCode)?.get(key);
      if (byCode !== undefined) {
        return { ok: true, value: byCode };
      }

      return {
        ok: false,
        allowedLabels: allowedLabelsMap.get(normalizedCode) ?? [],
      };
    },

    getAllowedLabels(dictCode: string): readonly string[] {
      return allowedLabelsMap.get(dictCode.trim().toLowerCase()) ?? [];
    },
  };
}

/**
 * Loads active Dictionary Items for the specified Dictionary codes from PostgreSQL in one query.
 */
export async function loadExcelDictTranslatorFromDb(
  db: Database,
  dictCodes: readonly string[],
): Promise<ExcelDictTranslator> {
  const uniqueCodes = Array.from(
    new Set(dictCodes.map((code) => code.trim().toLowerCase()).filter(Boolean)),
  );
  if (uniqueCodes.length === 0) {
    return createExcelDictTranslator({});
  }

  const rows = await db
    .select({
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

  const grouped: Record<string, ExcelDictEntry[]> = {};
  for (const row of rows) {
    const code = row.dictCode.toLowerCase();
    const list = grouped[code] ?? [];
    list.push({ value: row.value, label: row.label });
    grouped[code] = list;
  }

  return createExcelDictTranslator(grouped);
}
