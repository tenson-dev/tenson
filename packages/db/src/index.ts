export {
  checkDatabaseHealth,
  createDb,
  createDbPool,
  type CreateDbPoolConfig,
  type Database,
  type DatabaseHealthResult,
  type DbPool,
  type SlowQueryEvent,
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
  assertCanGovernTargetUser,
  assertCanMutateTargetUser,
  assertDataScopeWithinActorScope,
  assertNotSuperAdminRole,
  assertPermissionsWithinActorScope,
  AuthorizationGuardError,
  buildDataScopeFilter,
  buildDeptSubtreeFilter,
  type DataScopeColumns,
  type DbSelectable,
  DEPT_TREE_ADVISORY_LOCK_KEY,
  FILE_DATA_SCOPE_COLS,
  isDeptInDataScope,
  isLtreeDescendantOrEqual,
  isSubtreeInDataScope,
  resolveDeptSubtreeFilter,
  type TargetScopeAnchor,
  USER_DATA_SCOPE_COLS,
  withDataScope,
} from "./data-scope";
export { escapeLikePattern, toContainsLikePattern } from "./like";
export {
  MIGRATION_ADVISORY_LOCK_KEY,
  migrateDatabase,
  resolveMigrationsFolder,
  runDatabaseMigrations,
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
