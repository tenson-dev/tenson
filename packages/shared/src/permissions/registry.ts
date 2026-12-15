export const SUPER_ADMIN_ROLE_CODE = "super_admin" as const;

export const PERMISSION_TYPES = {
  DIR: "DIR",
  MENU: "MENU",
  ACTION: "ACTION",
} as const;

export const PERMISSION_TYPE_VALUES = [
  PERMISSION_TYPES.DIR,
  PERMISSION_TYPES.MENU,
  PERMISSION_TYPES.ACTION,
] as const;

export type PermissionType = (typeof PERMISSION_TYPE_VALUES)[number];
export type PermissionCheckMode = "ALL" | "ANY";

export interface PermissionEntryDeclaration<Code extends string = string> {
  readonly code: Code;
  readonly parentCode: string | null;
  readonly type: PermissionType;
  readonly routeKey: string | null;
  readonly icon: string | null;
  readonly sortOrder: number;
  /** Optional Admin shell Cmd+K keyword key (e.g. `kwUsers`) for MENU entries. */
  readonly menuKeywordKey?: string;
}

export interface PermissionCatalogEntry<Code extends string = string> {
  readonly code: Code;
  readonly parentCode: Code | null;
  readonly type: PermissionType;
  readonly routeKey: string | null;
  readonly icon: string | null;
  readonly sortOrder: number;
  readonly menuKeywordKey?: string;
  /** Optional explicit fallback label; when omitted, callers resolve via shared i18n messages. */
  readonly name?: string;
}

export interface AuditModuleDeclaration<Value extends string = string> {
  readonly value: Value;
}

export interface AuditActionModuleOption<Value extends string = string> {
  readonly value: Value;
}

export interface PermissionMenuMapping<Code extends string = string> {
  readonly code: Code;
  readonly parentCode: string;
  readonly routeKey: string;
  readonly icon: string | null;
  readonly sortOrder: number;
  readonly menuKeywordKey?: string;
}

export interface PermissionModuleDeclaration<
  Codes extends Readonly<Record<string, string>> = Readonly<Record<string, string>>,
  AuditValues extends string = string,
> {
  readonly id: string;
  readonly optional?: boolean;
  readonly permissions: Codes;
  readonly entries: readonly PermissionEntryDeclaration<Codes[keyof Codes]>[];
  readonly auditModules?: readonly AuditModuleDeclaration<AuditValues>[];
}

export function definePermissionModule<const Module extends PermissionModuleDeclaration>(
  module: Module,
): Module {
  return module;
}

type UnionToIntersection<U> = (U extends unknown ? (k: U) => void : never) extends (
  k: infer I,
) => void
  ? I
  : never;

type MergedPermissions<Modules extends readonly PermissionModuleDeclaration[]> =
  UnionToIntersection<Modules[number]["permissions"]>;

type ModulePermissionCode<Modules extends readonly PermissionModuleDeclaration[]> =
  Modules[number]["permissions"][keyof Modules[number]["permissions"]];

type ModuleAuditValue<Modules extends readonly PermissionModuleDeclaration[]> = NonNullable<
  Modules[number]["auditModules"]
>[number]["value"];

export function definePermissionRegistry<
  const Modules extends readonly PermissionModuleDeclaration[],
>(modules: Modules) {
  const modulesById = new Map<string, PermissionModuleDeclaration>();
  const permissionKeyOwners = new Map<string, string>();
  const entriesByCode = new Map<string, PermissionCatalogEntry>();
  const menuRouteKeys = new Set<string>();
  const auditValueSet = new Set<string>();

  const mergedPermissions: Record<string, string> = {};
  const catalog: PermissionCatalogEntry[] = [];
  const auditModules: AuditActionModuleOption[] = [];
  const menuMappings: PermissionMenuMapping[] = [];

  for (const mod of modules) {
    if (modulesById.has(mod.id)) {
      throw new Error(`Duplicate Permission module "${mod.id}"`);
    }
    modulesById.set(mod.id, mod);

    const moduleCodes = new Set<string>();
    for (const [key, code] of Object.entries(mod.permissions)) {
      if (permissionKeyOwners.has(key)) {
        throw new Error(
          `Duplicate Permission key "${key}" in module "${mod.id}" (already declared in "${permissionKeyOwners.get(key)}")`,
        );
      }
      if (entriesByCode.has(code) || moduleCodes.has(code)) {
        throw new Error(`Duplicate Permission code "${code}" in module "${mod.id}"`);
      }
      permissionKeyOwners.set(key, mod.id);
      moduleCodes.add(code);
      mergedPermissions[key] = code;
    }

    const declaredEntryCodes = new Set<string>();
    for (const entry of mod.entries) {
      if (!moduleCodes.has(entry.code)) {
        throw new Error(
          `Permission catalog entry "${entry.code}" in module "${mod.id}" is not declared in module.permissions`,
        );
      }
      if (declaredEntryCodes.has(entry.code) || entriesByCode.has(entry.code)) {
        throw new Error(`Duplicate Permission catalog entry "${entry.code}" in module "${mod.id}"`);
      }
      if (entry.parentCode !== null && !entriesByCode.has(entry.parentCode)) {
        throw new Error(
          `Permission "${entry.code}" declares parentCode "${entry.parentCode}" before its parent is registered`,
        );
      }
      if (entry.type === PERMISSION_TYPES.MENU) {
        if (!entry.routeKey) {
          throw new Error(`MENU Permission "${entry.code}" must declare a non-empty routeKey`);
        }
        if (menuRouteKeys.has(entry.routeKey)) {
          throw new Error(
            `Duplicate MENU routeKey "${entry.routeKey}" on Permission "${entry.code}"`,
          );
        }
        menuRouteKeys.add(entry.routeKey);
        if (entry.parentCode) {
          menuMappings.push({
            code: entry.code,
            parentCode: entry.parentCode,
            routeKey: entry.routeKey,
            icon: entry.icon,
            sortOrder: entry.sortOrder,
            menuKeywordKey: entry.menuKeywordKey,
          });
        }
      }

      declaredEntryCodes.add(entry.code);
      entriesByCode.set(entry.code, entry);
      catalog.push(entry);
    }

    for (const code of moduleCodes) {
      if (!declaredEntryCodes.has(code)) {
        throw new Error(
          `Permission code "${code}" declared in module "${mod.id}" is missing a catalog entry`,
        );
      }
    }

    for (const audit of mod.auditModules ?? []) {
      if (auditValueSet.has(audit.value)) {
        throw new Error(`Duplicate Audit Log module prefix "${audit.value}" in module "${mod.id}"`);
      }
      auditValueSet.add(audit.value);
      auditModules.push({ value: audit.value });
    }
  }

  type Code = Extract<ModulePermissionCode<Modules>, string>;
  type AuditValue = Extract<ModuleAuditValue<Modules>, string>;

  const typedPermissions = mergedPermissions as MergedPermissions<Modules>;
  const typedCatalog = catalog as unknown as readonly PermissionCatalogEntry<Code>[];
  const typedCodes = catalog.map((entry) => entry.code) as unknown as readonly Code[];
  const typedAuditModules =
    auditModules as unknown as readonly AuditActionModuleOption<AuditValue>[];
  const typedMenuMappings = menuMappings as unknown as readonly PermissionMenuMapping<Code>[];

  return {
    modules,
    permissions: typedPermissions,
    codes: typedCodes,
    catalog: typedCatalog,
    auditModules: typedAuditModules,
    menuMappings: typedMenuMappings,
    getModule: (id: string) => modulesById.get(id),
    getEntry: (code: string) => entriesByCode.get(code),
    compose<const ExtraModules extends readonly PermissionModuleDeclaration[]>(
      extraModules: ExtraModules,
    ) {
      return definePermissionRegistry([...modules, ...extraModules] as const);
    },
  };
}

export function hasPermissions<Code extends string = string>(
  heldPermissions: readonly string[],
  isSuperAdmin: boolean,
  required: Code | readonly Code[],
  mode: PermissionCheckMode = "ALL",
): boolean {
  if (isSuperAdmin) {
    return true;
  }
  const requiredList = Array.isArray(required) ? required : [required];
  if (requiredList.length === 0) {
    return true;
  }
  const heldSet = new Set(heldPermissions);
  return mode === "ANY"
    ? requiredList.some((code) => heldSet.has(code))
    : requiredList.every((code) => heldSet.has(code));
}
