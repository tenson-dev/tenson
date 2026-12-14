export {
  checkDatabaseHealth,
  createDb,
  createDbPool,
  type CreateDbPoolConfig,
  type Database,
  type DatabaseHealthResult,
  type DatabaseRetryOptions,
  type DatabaseTransaction,
  type DbClient,
  type DbPool,
  type DbSslMode,
  type DbSslOptions,
  DEFAULT_DB_CONNECTION_TIMEOUT_MS,
  DEFAULT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  DEFAULT_DB_IDLE_TIMEOUT_MS,
  DEFAULT_DB_LOCK_TIMEOUT_MS,
  DEFAULT_DB_POOL_MAX,
  DEFAULT_DB_STATEMENT_TIMEOUT_MS,
  DEFAULT_SLOW_QUERY_SQL_MAX_LENGTH,
  isRetryableDatabaseError,
  resolveDbConnectionTls,
  resolveDbSslConfig,
  type ResolvedDbConnectionTls,
  type SlowQueryEvent,
  truncateSqlForLog,
  withDatabaseRetry,
} from "./client";
export {
  computeBlindIndex,
  createFieldCryptoKeyRing,
  type CreateFieldCryptoKeyRingOptions,
  decryptField,
  encryptField,
  FieldCryptoError,
  type FieldCryptoKeyRing,
  parseLegacyEncryptionKeys,
} from "./crypto";
export { ltree } from "./custom-types/ltree";
export {
  buildDataScopeFilter,
  buildDeptSubtreeFilter,
  type DataScopeColumns,
  type DbSelectable,
  DEPT_TREE_ADVISORY_LOCK_KEY,
  FILE_DATA_SCOPE_COLS,
  filterDeptIdsInDataScope,
  type InvalidLtreePathEvent,
  type InvalidLtreePathLogger,
  isDeptInDataScope,
  isSubtreeInDataScope,
  resolveDeptSubtreeFilter,
  setInvalidLtreePathLogger,
  USER_DATA_SCOPE_COLS,
  withDataScope,
} from "./data-scope";
export { escapeLikePattern, matchesKeyword, toContainsLikePattern } from "./like";
export {
  type ApplyMigrationsOptions,
  DEFAULT_MIGRATION_LOCK_TIMEOUT_MS,
  DEFAULT_MIGRATION_STATEMENT_TIMEOUT_MS,
  MIGRATION_ADVISORY_LOCK_KEY,
  migrateDatabase,
  type MigrationPhase,
  resolveMigrationsFolder,
  runDatabaseMigrations,
  type RunDatabaseMigrationsOptions,
  type RunDatabaseMigrationsResult,
} from "./migrate";
export type { AuditLogPayload } from "./schema/audit-logs";
export * as schema from "./schema/index";
export {
  createEncryptedSearchableField,
  type CreateEncryptedSearchableFieldOptions,
  type EncryptedSearchableField,
  type SealedFieldValue,
  SearchableFieldValidationError,
} from "./searchable-field";
export { seedRbacCore, type SeedRbacCoreResult } from "./seed";
