import { agentPermissionModule } from "./agent";
import { examplePermissionModule } from "./example";
import { logPermissionModule } from "./log";
import { monitorPermissionModule } from "./monitor";
import {
  type AuditActionModuleOption,
  definePermissionRegistry,
  type PermissionCatalogEntry,
  type PermissionModuleDeclaration,
} from "./registry";
import { systemPermissionModule } from "./system";

export {
  type AuditActionModuleOption,
  type AuditModuleDeclaration,
  definePermissionModule,
  definePermissionRegistry,
  hasPermissions,
  PERMISSION_TYPE_VALUES,
  PERMISSION_TYPES,
  type PermissionCatalogEntry,
  type PermissionCheckMode,
  type PermissionEntryDeclaration,
  type PermissionMenuMapping,
  type PermissionModuleDeclaration,
  type PermissionType,
  SUPER_ADMIN_ROLE_CODE,
} from "./registry";
export { agentPermissionModule } from "./agent";
export { examplePermissionModule } from "./example";
export { logPermissionModule } from "./log";
export { monitorPermissionModule } from "./monitor";
export { systemPermissionModule } from "./system";

export const CORE_PERMISSION_MODULES = [
  agentPermissionModule,
  systemPermissionModule,
  monitorPermissionModule,
  logPermissionModule,
] as const;

export const DEMO_PERMISSION_MODULES = [examplePermissionModule] as const;

export const corePermissionRegistry = definePermissionRegistry(CORE_PERMISSION_MODULES);
export const allPermissionRegistry = corePermissionRegistry.compose(DEMO_PERMISSION_MODULES);

export interface PermissionRegistryOptions {
  readonly includeDemoModules?: boolean;
  readonly extraModules?: readonly PermissionModuleDeclaration[];
}

export function createPermissionRegistry(options: PermissionRegistryOptions = {}) {
  const base = options.includeDemoModules ? allPermissionRegistry : corePermissionRegistry;
  return options.extraModules && options.extraModules.length > 0
    ? base.compose(options.extraModules)
    : base;
}

export const CORE_PERMISSIONS = corePermissionRegistry.permissions;
export const EXAMPLE_PERMISSIONS = examplePermissionModule.permissions;
export const PERMISSIONS = allPermissionRegistry.permissions;

export type CorePermissionCode = (typeof CORE_PERMISSIONS)[keyof typeof CORE_PERMISSIONS];
export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export type AuditActionModuleValue = (typeof allPermissionRegistry.auditModules)[number]["value"];

export const ALL_PERMISSION_CODES: readonly CorePermissionCode[] = corePermissionRegistry.codes;

export function getPermissionCodes(
  options: { readonly includeDemoModules?: boolean } = {},
): readonly PermissionCode[] {
  return options.includeDemoModules ? allPermissionRegistry.codes : corePermissionRegistry.codes;
}

/**
 * Code-owned single source of truth for production Permission definitions (ADR-0005).
 * Excludes optional demo/example modules by default; use `getPermissionCatalog({ includeDemoModules: true })`
 * when demo modules are explicitly enabled.
 */
export const PERMISSION_CATALOG: readonly PermissionCatalogEntry<CorePermissionCode>[] =
  corePermissionRegistry.catalog;

export const ALL_PERMISSION_CATALOG: readonly PermissionCatalogEntry<PermissionCode>[] =
  allPermissionRegistry.catalog;

export function getPermissionCatalog(
  options: { readonly includeDemoModules?: boolean } = {},
): readonly PermissionCatalogEntry<PermissionCode>[] {
  return options.includeDemoModules
    ? allPermissionRegistry.catalog
    : corePermissionRegistry.catalog;
}

/**
 * Code-owned Audit Log module filter catalog automatically aggregated from registered Permission modules.
 * Excludes optional demo/example modules by default.
 */
export const AUDIT_ACTION_MODULES: readonly AuditActionModuleOption<AuditActionModuleValue>[] =
  corePermissionRegistry.auditModules;

export const ALL_AUDIT_ACTION_MODULES: readonly AuditActionModuleOption<AuditActionModuleValue>[] =
  allPermissionRegistry.auditModules;

export function getAuditActionModules(
  options: { readonly includeDemoModules?: boolean } = {},
): readonly AuditActionModuleOption<AuditActionModuleValue>[] {
  return options.includeDemoModules
    ? allPermissionRegistry.auditModules
    : corePermissionRegistry.auditModules;
}

export const PERMISSION_MENU_MAPPINGS = corePermissionRegistry.menuMappings;
