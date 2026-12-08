export interface WiringContext {
  readonly kebabSingular: string;
  readonly kebabPlural: string;
  readonly camelSingular: string;
  readonly camelPlural: string;
  readonly pascalSingular: string;
  readonly pascalPlural: string;
  readonly label: string;
  readonly group: string;
  readonly groupLabel: string;
  readonly groupUpper: string;
  readonly permissionPrefix: string;
  readonly permissionConstBase: string;
  readonly routePath: string;
  readonly apiBasePath: string;
  readonly tableExport: string;
  readonly rowTypeName: string;
  readonly newRowTypeName: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function wireSchemaIndex(source: string, ctx: WiringContext): string {
  const importPathPattern = new RegExp(`["']\\./${escapeRegExp(ctx.kebabPlural)}["']`);
  if (importPathPattern.test(source)) {
    return source;
  }

  const line = `export { ${ctx.tableExport}, type ${ctx.newRowTypeName}, type ${ctx.rowTypeName} } from "./${ctx.kebabPlural}";`;
  const trimmed = source.trimEnd();
  return `${trimmed}\n${line}\n`;
}

export function wirePermissionsFile(source: string, ctx: WiringContext): string {
  let next = source;

  // 1. Wire PERMISSIONS constants
  const permAnchor = "} as const;\n\nexport type PermissionCode";
  const permEndIdx = next.indexOf(permAnchor);
  if (permEndIdx === -1) {
    throw new Error(
      "Could not locate PERMISSIONS closing anchor in packages/shared/src/permissions.ts",
    );
  }

  const permBlock = next.slice(0, permEndIdx);
  const permAdditions: string[] = [];

  if (!new RegExp(`\\b${escapeRegExp(ctx.groupUpper)}\\s*:`).test(permBlock)) {
    permAdditions.push(`  ${ctx.groupUpper}: "${ctx.group}",`);
  }

  const permEntries: Array<[string, string]> = [
    [`${ctx.permissionConstBase}_LIST`, `${ctx.permissionPrefix}:list`],
    [`${ctx.permissionConstBase}_CREATE`, `${ctx.permissionPrefix}:create`],
    [`${ctx.permissionConstBase}_UPDATE`, `${ctx.permissionPrefix}:update`],
    [`${ctx.permissionConstBase}_DELETE`, `${ctx.permissionPrefix}:delete`],
  ];

  for (const [key, value] of permEntries) {
    if (!new RegExp(`\\b${escapeRegExp(key)}\\s*:`).test(permBlock)) {
      permAdditions.push(`  ${key}: "${value}",`);
    }
  }

  if (permAdditions.length > 0) {
    const insertStr = `\n${permAdditions.join("\n")}\n`;
    next = `${next.slice(0, permEndIdx)}${insertStr}${next.slice(permEndIdx)}`;
  }

  // 2. Wire PERMISSION_CATALOG (parent DIR before child MENU & ACTION, grouped per DIR)
  const catalogStartMarker =
    "export const PERMISSION_CATALOG: readonly PermissionCatalogEntry[] = [";
  const catalogEndMarker = "] as const;\n\nexport interface AuditActionModuleOption";
  const catalogStartIdx = next.indexOf(catalogStartMarker);
  const catalogEndIdx = next.indexOf(catalogEndMarker);

  if (catalogStartIdx === -1 || catalogEndIdx === -1) {
    throw new Error(
      "Could not locate PERMISSION_CATALOG block in packages/shared/src/permissions.ts",
    );
  }

  const catalogBody = next.slice(catalogStartIdx, catalogEndIdx);
  const dirCodePattern = new RegExp(`code:\\s*PERMISSIONS\\.${escapeRegExp(ctx.groupUpper)}\\b`);
  const hasDirEntry = dirCodePattern.test(catalogBody);
  const hasListEntry = new RegExp(
    `code:\\s*PERMISSIONS\\.${escapeRegExp(ctx.permissionConstBase)}_LIST\\b`,
  ).test(catalogBody);

  const buildMenuAndActions = (menuSortOrder: number): string => {
    const entries: string[] = [];
    if (!hasListEntry) {
      entries.push(`  {
    code: PERMISSIONS.${ctx.permissionConstBase}_LIST,
    parentCode: PERMISSIONS.${ctx.groupUpper},
    name: "${ctx.label}",
    type: PERMISSION_TYPES.MENU,
    routeKey: "${ctx.routePath}",
    icon: "layers",
    sortOrder: ${menuSortOrder},
  },`);
    }
    const actionSpecs: Array<[string, string, number]> = [
      ["CREATE", `新增${ctx.label}`, 10],
      ["UPDATE", `编辑${ctx.label}`, 20],
      ["DELETE", `删除${ctx.label}`, 30],
    ];
    for (const [suffix, actionName, sortOrder] of actionSpecs) {
      const codeKey = `${ctx.permissionConstBase}_${suffix}`;
      if (!new RegExp(`code:\\s*PERMISSIONS\\.${escapeRegExp(codeKey)}\\b`).test(catalogBody)) {
        entries.push(`  {
    code: PERMISSIONS.${codeKey},
    parentCode: PERMISSIONS.${ctx.permissionConstBase}_LIST,
    name: "${actionName}",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: ${sortOrder},
  },`);
      }
    }
    return entries.join("\n");
  };

  if (!hasDirEntry) {
    // New DIR group: compute max sortOrder across existing DIR entries and append at end of catalog
    const dirSortMatches = Array.from(
      catalogBody.matchAll(/type:\s*PERMISSION_TYPES\.DIR[\s\S]*?sortOrder:\s*(\d+)/g),
    );
    const maxDirSort = dirSortMatches.reduce(
      (max, match) => Math.max(max, Number(match[1] ?? 0)),
      0,
    );
    const nextDirSort = maxDirSort + 10;

    const dirBlock = `  {
    code: PERMISSIONS.${ctx.groupUpper},
    parentCode: null,
    name: "${ctx.groupLabel}",
    type: PERMISSION_TYPES.DIR,
    routeKey: "/${ctx.group}",
    icon: "folder",
    sortOrder: ${nextDirSort},
  },`;
    const childrenBlock = buildMenuAndActions(10);
    const blockToInsert = childrenBlock ? `${dirBlock}\n${childrenBlock}\n` : `${dirBlock}\n`;

    next = `${next.slice(0, catalogEndIdx)}${blockToInsert}${next.slice(catalogEndIdx)}`;
  } else {
    // Existing DIR group: insert right before the next DIR entry (or end of catalog) to stay aligned with ADMIN_MENU_TREE
    const dirMatch = dirCodePattern.exec(catalogBody);
    const dirPosInFile = catalogStartIdx + (dirMatch?.index ?? 0);

    // Search forward from dirPosInFile for the next DIR entry's opening "  {"
    const afterDirText = next.slice(dirPosInFile, catalogEndIdx);
    const currentDirEndMatch = /type:\s*PERMISSION_TYPES\.DIR/.exec(afterDirText);
    const searchFrom =
      dirPosInFile +
      (currentDirEndMatch ? currentDirEndMatch.index + currentDirEndMatch[0].length : 0);
    const remainingText = next.slice(searchFrom, catalogEndIdx);
    const nextDirTypeMatch = /type:\s*PERMISSION_TYPES\.DIR/.exec(remainingText);

    let insertPos = catalogEndIdx;
    if (nextDirTypeMatch) {
      const nextDirTypeAbs = searchFrom + nextDirTypeMatch.index;
      const beforeNextDir = next.slice(0, nextDirTypeAbs);
      const lastObjOpen = beforeNextDir.lastIndexOf("\n  {");
      if (lastObjOpen !== -1) {
        insertPos = lastObjOpen + 1;
      }
    }

    const groupSlice = next.slice(dirPosInFile, insertPos);
    const childSortMatches = Array.from(
      groupSlice.matchAll(
        new RegExp(
          `parentCode:\\s*PERMISSIONS\\.${escapeRegExp(ctx.groupUpper)}[\\s\\S]*?sortOrder:\\s*(\\d+)`,
          "g",
        ),
      ),
    );
    const maxChildSort = childSortMatches.reduce(
      (max, match) => Math.max(max, Number(match[1] ?? 0)),
      0,
    );

    const childrenBlock = buildMenuAndActions(maxChildSort + 10);
    if (childrenBlock.length > 0) {
      next = `${next.slice(0, insertPos)}${childrenBlock}\n${next.slice(insertPos)}`;
    }
  }

  // 3. Wire AUDIT_ACTION_MODULES
  const auditStartMarker =
    "export const AUDIT_ACTION_MODULES: readonly AuditActionModuleOption[] = [";
  const auditStartIdx = next.indexOf(auditStartMarker);
  if (auditStartIdx !== -1) {
    const auditEndAnchor = "] as const;\n\nexport type PermissionCheckMode";
    const auditEndIdx = next.indexOf(auditEndAnchor, auditStartIdx);
    if (auditEndIdx !== -1) {
      const auditSlice = next.slice(auditStartIdx, auditEndIdx);
      const auditPrefix = `${ctx.permissionPrefix}:`;
      if (!auditSlice.includes(`"${auditPrefix}"`)) {
        const entry = `  { label: "${ctx.label}", value: "${auditPrefix}" },\n`;
        next = `${next.slice(0, auditEndIdx)}${entry}${next.slice(auditEndIdx)}`;
      }
    }
  }

  return next;
}

export function wireApiAppFile(source: string, ctx: WiringContext): string {
  let next = source;
  const routeFactory = `create${ctx.pascalPlural}Route`;
  const importLine = `import { ${routeFactory} } from "./modules/${ctx.kebabPlural}/route";`;

  if (!next.includes(`./modules/${ctx.kebabPlural}/route`)) {
    const anchor = "\nexport interface AppDeps {";
    const anchorIdx = next.indexOf(anchor);
    if (anchorIdx === -1) {
      throw new Error("Could not locate AppDeps anchor in apps/api/src/app.ts");
    }
    next = `${next.slice(0, anchorIdx)}\n${importLine}${next.slice(anchorIdx)}`;
  }

  const mountCall = `  app.route("/", ${routeFactory}(runtime));`;
  if (!next.includes(`${routeFactory}(runtime)`)) {
    const mountFnStart = next.indexOf("function mountOpenApiRoutes(");
    if (mountFnStart === -1) {
      throw new Error("Could not locate mountOpenApiRoutes in apps/api/src/app.ts");
    }
    const mountFnEndAnchor = "\n}\n\nexport function createAppWithRuntime(";
    const mountFnEndIdx = next.indexOf(mountFnEndAnchor, mountFnStart);
    if (mountFnEndIdx === -1) {
      throw new Error("Could not locate end of mountOpenApiRoutes in apps/api/src/app.ts");
    }
    next = `${next.slice(0, mountFnEndIdx)}\n${mountCall}${next.slice(mountFnEndIdx)}`;
  }

  return next;
}

export function wireAdminMenuFile(source: string, ctx: WiringContext): string {
  let next = source;
  const iconName = "Layers01Icon";

  // 1. Ensure Layers01Icon import exists
  const iconsImportEnd = '} from "@hugeicons/core-free-icons";';
  const iconsImportEndIdx = next.indexOf(iconsImportEnd);
  if (iconsImportEndIdx !== -1) {
    const importSlice = next.slice(0, iconsImportEndIdx);
    if (!new RegExp(`\\b${iconName}\\b`).test(importSlice)) {
      next = `${next.slice(0, iconsImportEndIdx)}  ${iconName},\n${next.slice(iconsImportEndIdx)}`;
    }
  }

  // 2. Wire MENU_LEAF_KEYWORDS
  const kwAnchor = "} as const satisfies Partial<Record<AdminRoutePath, readonly string[]>>;";
  const kwEndIdx = next.indexOf(kwAnchor);
  if (kwEndIdx === -1) {
    throw new Error("Could not locate MENU_LEAF_KEYWORDS anchor in apps/admin/src/lib/menu.ts");
  }
  const kwStartIdx = next.indexOf("export const MENU_LEAF_KEYWORDS");
  const kwSlice = next.slice(kwStartIdx, kwEndIdx);
  if (!kwSlice.includes(`"${ctx.routePath}"`)) {
    const kwEntry = `  "${ctx.routePath}": ["${ctx.label}", "${ctx.kebabPlural}", "${ctx.camelPlural}"],\n`;
    next = `${next.slice(0, kwEndIdx)}${kwEntry}${next.slice(kwEndIdx)}`;
  }

  // 3. Wire MENU_LEAF_ICONS
  const iconsAnchor = "} as const satisfies Record<MenuLeafRoutePath, AdminMenuIcon>;";
  const iconsEndIdx = next.indexOf(iconsAnchor);
  if (iconsEndIdx === -1) {
    throw new Error("Could not locate MENU_LEAF_ICONS anchor in apps/admin/src/lib/menu.ts");
  }
  const iconsStartIdx = next.indexOf("export const MENU_LEAF_ICONS");
  const iconsSlice = next.slice(iconsStartIdx, iconsEndIdx);
  if (!iconsSlice.includes(`"${ctx.routePath}"`)) {
    const iconEntry = `  "${ctx.routePath}": ${iconName},\n`;
    next = `${next.slice(0, iconsEndIdx)}${iconEntry}${next.slice(iconsEndIdx)}`;
  }

  return next;
}

export function wireAdminQueryKeysFile(source: string, ctx: WiringContext): string {
  const anchor = "} as const satisfies Record<string, readonly AppQueryKey[]>;";
  const anchorIdx = source.indexOf(anchor);
  if (anchorIdx === -1) {
    throw new Error(
      "Could not locate INVALIDATE_SCOPES anchor in apps/admin/src/lib/query-keys.ts",
    );
  }

  const startIdx = source.indexOf("export const INVALIDATE_SCOPES");
  const scopeSlice = source.slice(startIdx, anchorIdx);
  if (new RegExp(`\\b${escapeRegExp(ctx.camelPlural)}\\s*:`).test(scopeSlice)) {
    return source;
  }

  const entry = `  ${ctx.camelPlural}: [\n    ["get", "${ctx.apiBasePath}"],\n    ["get", "${ctx.apiBasePath}/{id}"],\n  ],\n`;
  return `${source.slice(0, anchorIdx)}${entry}${source.slice(anchorIdx)}`;
}
