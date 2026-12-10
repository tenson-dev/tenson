import type { EntityTranslationLocale } from "@workspace/shared/i18n";
import { bigint, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const sysTranslations = pgTable(
  "sys_translations",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    locale: text("locale").$type<EntityTranslationLocale>().notNull(),
    translations: jsonb("translations").$type<Record<string, string>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("sys_translations_entity_locale_uidx").on(
      table.entityType,
      table.entityId,
      table.locale,
    ),
  ],
);
