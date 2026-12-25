import { type Database, schema, toContainsLikePattern } from "@tenson/db";
import {
  DEFAULT_LOCALE,
  ENTITY_TRANSLATION_LOCALES,
  type EntityTranslationLocale,
  type Locale,
} from "@tenson/shared/i18n";
import { and, eq, exists, ilike, inArray, sql, type SQLWrapper } from "drizzle-orm";

import { TRANSLATABLE_FIELDS, type EntityType, type EntityField } from "./registry";

type EntityId = number | string;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type EntityTranslations<Type extends EntityType = EntityType> = Partial<
  Record<EntityTranslationLocale, Partial<Record<EntityField<Type>, string>>>
>;
type TranslationLabels = Partial<Record<EntityTranslationLocale, string>>;

const { sysTranslations } = schema;

function translationField(field: EntityField) {
  return sql<string | null>`NULLIF(btrim(${sysTranslations.translations} ->> ${field}::text), '')`;
}

export function matchesEntityTranslation<Type extends EntityType>(
  db: Pick<Database, "select">,
  entityType: Type,
  entityId: SQLWrapper,
  field: EntityField<Type>,
  keyword: string,
) {
  return exists(
    db
      .select({ id: sysTranslations.id })
      .from(sysTranslations)
      .where(
        and(
          eq(sysTranslations.entityType, entityType),
          eq(sysTranslations.entityId, sql`${entityId}::text`),
          inArray(sysTranslations.locale, ENTITY_TRANSLATION_LOCALES),
          ilike(translationField(field), toContainsLikePattern(keyword)),
        ),
      ),
  );
}

export function effectiveEntityTranslation<Type extends EntityType>(
  db: Pick<Database, "select">,
  entityType: Type,
  entityId: SQLWrapper,
  field: EntityField<Type>,
  locale: Locale,
  base: SQLWrapper,
): SQLWrapper {
  if (locale === DEFAULT_LOCALE) return base;
  const translated = db
    .select({ value: translationField(field) })
    .from(sysTranslations)
    .where(
      and(
        eq(sysTranslations.entityType, entityType),
        eq(sysTranslations.entityId, sql`${entityId}::text`),
        eq(sysTranslations.locale, locale),
      ),
    );
  return sql<string>`COALESCE((${translated}), ${base})`;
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

export async function upsertEntityRecordTranslations<Type extends EntityType>(
  tx: Transaction,
  entityType: Type,
  entityId: EntityId,
  input: EntityTranslations<Type> | undefined,
) {
  const hasInput =
    input !== undefined &&
    ENTITY_TRANSLATION_LOCALES.some((locale) => {
      const changes = input[locale];
      return changes !== undefined && Object.keys(changes).length > 0;
    });
  if (!hasInput) return { before: {}, after: {} };

  const id = String(entityId);
  const before = (await listEntityTranslations(tx, entityType, [id])).get(id) ?? {};
  const after = { ...before };
  const emptyLocales: EntityTranslationLocale[] = [];
  const updates: (typeof sysTranslations.$inferInsert)[] = [];

  // The business record is locked by its caller, keeping the base row,
  // Entity Translations and Audit Log snapshots in the same write order.
  for (const locale of ENTITY_TRANSLATION_LOCALES) {
    const changes = input?.[locale];
    if (!changes) continue;
    const values = { ...before[locale] };
    for (const field of TRANSLATABLE_FIELDS[entityType] as readonly EntityField<Type>[]) {
      const value = changes[field];
      if (value === undefined) continue;
      const trimmed = value.trim();
      if (trimmed) values[field] = trimmed;
      else delete values[field];
    }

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

  return { before, after };
}

export function pickEntityTranslations<Type extends EntityType>(
  translations: Map<string, EntityTranslations>,
  entityType: Type,
  entityId: EntityId,
): EntityTranslations<Type> {
  const record = translations.get(String(entityId));
  const result: EntityTranslations = {};
  for (const locale of ENTITY_TRANSLATION_LOCALES) {
    const values = record?.[locale];
    if (!values) continue;
    const fields = Object.fromEntries(
      TRANSLATABLE_FIELDS[entityType].flatMap((field) =>
        values[field] === undefined ? [] : [[field, values[field]]],
      ),
    );
    if (Object.keys(fields).length) result[locale] = fields;
  }
  return result as EntityTranslations<Type>;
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
  const changes: EntityTranslations = {};
  for (const locale of ENTITY_TRANSLATION_LOCALES) {
    if (input?.[locale] !== undefined) changes[locale] = { [field]: input[locale] };
  }
  const { before, after } = await upsertEntityRecordTranslations(tx, entityType, entityId, changes);
  return { before: getTranslationLabels(before, field), after: getTranslationLabels(after, field) };
}

export async function deleteByEntity(tx: Transaction, entityType: EntityType, entityId: EntityId) {
  const id = String(entityId);
  await tx
    .delete(sysTranslations)
    .where(and(eq(sysTranslations.entityType, entityType), eq(sysTranslations.entityId, id)));
}
