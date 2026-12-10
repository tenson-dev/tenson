# Polymorphic entity translation table with base-table fallback for dynamic data

We localize dynamic database entities using a Medusa v2–style polymorphic `sys_translations` table (`id`, `entity_type`, `entity_id TEXT`, `locale`, `translations JSONB`, `created_at`, `updated_at`, with `UNIQUE(entity_type, entity_id, locale)`) governed by a code-owned translatable-entity registry and centralized `translationService`, while keeping each base table's canonical text columns (`sys_dict_types.name`, `sys_dict_data.label`) as the mandatory default-**Locale** (`zh-CN`) fallback. Phase 1 registers only **Dictionary** (`dict_type.name`) and **Dictionary Item** (`dict_item.label`), leaving `remark` and user-authored records (**Department**, **Role**, **User**, **Notice**, **System Config**, historical logs) single-language while allowing future modules to opt in without schema migrations.

## Considered Options

- **Inline `*_i18n` JSONB columns on each table (`name_i18n`, `label_i18n`)**: Zero joins, but pollutes every newly localized business table with extra columns and schema migrations.
- **Per-entity normalized translation tables (Vendure style, e.g. `sys_dict_data_translations`)**: Strong SQL foreign keys and native single-table indexing/collation, but requires creating and wiring a companion table for every localized entity.
- **Code-only mapping for built-in **Dictionaries** without DB storage**: Zero migration, but prevents administrators from localizing custom **Dictionaries** or editing built-in labels online.

## Consequences

- **Single source of truth & blank-string protection**: `sys_translations` stores non-default **Locales** only; writes reject or strip `DEFAULT_LOCALE` and empty/whitespace-only strings (removing the translation row once all fields are cleared) so empty values never block `NULLIF(btrim(...), '')` fallback to base-table text.
- **Transactional orphan cleanup**: Because polymorphic `entity_id` has no SQL foreign key, entity deletions (`removeType`, `removeItem`, and any future registered entity) must call `translationService.deleteByEntity(tx, entityType, entityId)` inside the same database transaction, verified by integration tests.
- **Public lookup caching & Excel translation**: `dict:type:{code}` Redis cache hydrates **Dictionary Items** with their **Entity Translations** in one batch query; `GET /api/dictionaries/by-code/{code}` returns both the request-**Locale**-projected `label` (for external API consumers) and the full `labels` map (so `apps/admin` switches **Locale** instantaneously without refetching dictionaries), and Excel import matches labels across all supported **Locales** plus raw `value`.
- **Editing UX & scaling boundary**: Phase 1 embeds translation inputs inline within the existing **Dictionary** / **Dictionary Item** create and edit dialogs (deferring a standalone Translation Center screen until 3+ entities opt in). For future large-scale tables requiring multi-language full-text search or ICU collation sorting, use a dedicated search engine or per-entity translation table rather than querying `sys_translations` JSONB directly.
- **Multi-tenant readiness**: Aligns with ADR-0006—the future multi-tenant SaaS edition adds `organization_id` and RLS to `sys_translations` alongside other tenant tables.
