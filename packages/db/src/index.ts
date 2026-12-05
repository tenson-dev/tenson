export {
  checkDatabaseHealth,
  createDb,
  createDbPool,
  type Database,
  type DatabaseHealthResult,
} from "./client";
export { ltree } from "./custom-types/ltree";
export {
  assertCanMutateTargetUser,
  assertDataScopeWithinActorScope,
  assertNotSuperAdminRole,
  assertPermissionsWithinActorScope,
  AuthorizationGuardError,
  buildDataScopeFilter,
  type DataScopeColumns,
  isDeptInDataScope,
  withDataScope,
} from "./data-scope";
export { migrateDatabase } from "./migrate";
export * as schema from "./schema/index";
export { seedRbacCore, type SeedRbacCoreResult } from "./seed";
