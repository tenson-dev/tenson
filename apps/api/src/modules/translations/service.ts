import { type Database, schema } from "@workspace/db";
import {
  DEFAULT_LOCALE,
  ENTITY_TRANSLATION_LOCALES,
  type EntityTranslationLocale,
  type Locale,
} from "@workspace/shared/i18n";
import { and, eq, inArray, sql } from "drizzle-orm";

const TRANSLATABLE_FIELDS = {
  dict_type: ["name"],
  dict_item: ["label"],
} as const;

type EntityType = keyof typeof TRANSLATABLE_FIELDS;
type EntityField = (typeof TRANSLATABLE_FIELDS)[EntityType][number];
type EntityId = number | string;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type EntityTranslations = Partial<
  Record<EntityTranslationLocale, Partial<Record<EntityField, string>>>
>;
type TranslationLabels = Partial<Record<EntityTranslationLocale, string>>;

const { sysTranslations } = schema;

export function translationField(field: EntityField) {
  return sql<string | null>`NULLIF(btrim(${sysTranslations.translations} ->> ${field}::text), '')`;
}

export async function listEntityTranslations(
  db: Pick<Database, "select">,
  entityType: EntityType,
  entityIds: readonly EntityId[],
): Promise<Map<string, EntityTranslations>> {
  const translations = new Map<string, EntityTranslations>();
  if (entityIds.length === 0) return translations;

  const fields = TRANSLATABLE_FIELDS[entityType];
  const fieldPairs = fields.flatMap((field) => [sql`${field}::text`, translationField(field)]);
  const rows = await db
    .select({
      entityId: sysTranslations.entityId,
      locale: sysTranslations.locale,
      values: sql<Partial<Record<EntityField, string>>>`
        jsonb_strip_nulls(jsonb_build_object(${sql.join(fieldPairs, sql`, `)}))
      `,
    })
    .from(sysTranslations)
    .where(
      and(
        eq(sysTranslations.entityType, entityType),
        inArray(sysTranslations.entityId, entityIds.map(String)),
        inArray(sysTranslations.locale, ENTITY_TRANSLATION_LOCALES),
      ),
    );

  for (const row of rows) {
    if (Object.keys(row.values).length === 0) continue;
    const record = translations.get(row.entityId) ?? {};
    record[row.locale] = row.values;
    translations.set(row.entityId, record);
  }

  return translations;
}

export function getTranslationLabels(
  translations: EntityTranslations | undefined,
  field: EntityField,
): TranslationLabels {
  const labels: TranslationLabels = {};
  for (const locale of ENTITY_TRANSLATION_LOCALES) {
    const value = translations?.[locale]?.[field];
    if (value !== undefined) labels[locale] = value;
  }
  return labels;
}

export function applyTranslations(
  base: string,
  translations: EntityTranslations | undefined,
  field: EntityField,
): Record<Locale, string> {
  return {
    [DEFAULT_LOCALE]: base,
    "en-US": translations?.["en-US"]?.[field] ?? base,
    "ja-JP": translations?.["ja-JP"]?.[field] ?? base,
  };
}

export async function upsertEntityTranslations(
  tx: Transaction,
  entityType: EntityType,
  entityId: EntityId,
  input: TranslationLabels | undefined,
  field: EntityField,
) {
  if (!TRANSLATABLE_FIELDS[entityType].some((allowedField) => allowedField === field)) {
    throw new Error("Field is outside the Entity Translation registry");
  }

  const id = String(entityId);
  const before = (await listEntityTranslations(tx, entityType, [id])).get(id) ?? {};
  const after = { ...before };
  const emptyLocales: EntityTranslationLocale[] = [];
  const updates: (typeof sysTranslations.$inferInsert)[] = [];

  // The Dictionary or Dictionary Item is locked by its caller, keeping the base row,
  // Entity Translations and Audit Log snapshots in the same write order.
  for (const locale of ENTITY_TRANSLATION_LOCALES) {
    const value = input?.[locale];
    if (value === undefined) continue;
    const values = { ...before[locale] };
    const trimmed = value.trim();
    if (trimmed) values[field] = trimmed;
    else delete values[field];

    if (Object.keys(values).length === 0) {
      emptyLocales.push(locale);
      delete after[locale];
    } else {
      updates.push({ entityType, entityId: id, locale, translations: values });
      after[locale] = values;
    }
  }

  if (emptyLocales.length > 0) {
    await tx
      .delete(sysTranslations)
      .where(
        and(
          eq(sysTranslations.entityType, entityType),
          eq(sysTranslations.entityId, id),
          inArray(sysTranslations.locale, emptyLocales),
        ),
      );
  }

  if (updates.length > 0) {
    await tx
      .insert(sysTranslations)
      .values(updates)
      .onConflictDoUpdate({
        target: [sysTranslations.entityType, sysTranslations.entityId, sysTranslations.locale],
        set: { translations: sql`excluded.translations`, updatedAt: new Date() },
      });
  }

  return {
    before: getTranslationLabels(before, field),
    after: getTranslationLabels(after, field),
  };
}

export async function deleteByEntity(tx: Transaction, entityType: EntityType, entityId: EntityId) {
  const id = String(entityId);
  await tx
    .delete(sysTranslations)
    .where(and(eq(sysTranslations.entityType, entityType), eq(sysTranslations.entityId, id)));
}
