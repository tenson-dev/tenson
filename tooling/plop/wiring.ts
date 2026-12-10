import type { Locale } from "@workspace/shared/i18n";
import ts from "typescript";

import { buildModuleLabels, type LocalizedLabels } from "./localization";

export interface WiringContext {
  readonly kebabSingular: string;
  readonly kebabPlural: string;
  readonly camelSingular: string;
  readonly camelPlural: string;
  readonly pascalSingular: string;
  readonly pascalPlural: string;
  readonly labels: LocalizedLabels;
  readonly group: string;
  readonly groupLabels: LocalizedLabels;
  readonly groupUpper: string;
  readonly permissionPrefix: string;
  readonly permissionConstBase: string;
  readonly routePath: string;
  readonly apiBasePath: string;
  readonly tableExport: string;
  readonly rowTypeName: string;
  readonly newRowTypeName: string;
}

function parseTsSource(source: string, fileName = "target.ts"): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.ES2022, true);
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function findVariableInitializer(sourceFile: ts.SourceFile, name: string): ts.Expression | null {
  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer) {
        return unwrapExpression(decl.initializer);
      }
    }
  }
  return null;
}

function getPropertyKeyText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

function findObjectLiteralProperty(
  obj: ts.ObjectLiteralExpression,
  key: string,
): ts.PropertyAssignment | null {
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) && getPropertyKeyText(prop.name) === key) {
      return prop;
    }
  }
  return null;
}

function insertBeforeClosingToken(source: string, closePos: number, insertion: string): string {
  const before = source.slice(0, closePos);
  const needsLeadingNewline = before.length > 0 && !before.endsWith("\n");
  const normalized = insertion.endsWith("\n") ? insertion : `${insertion}\n`;
  return `${before}${needsLeadingNewline ? "\n" : ""}${normalized}${source.slice(closePos)}`;
}

export function wireSchemaIndex(source: string, ctx: WiringContext): string {
  const sourceFile = parseTsSource(source, "packages/db/src/schema/index.ts");
  const targetModule = `./${ctx.kebabPlural}`;

  for (const stmt of sourceFile.statements) {
    if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.moduleSpecifier.text === targetModule
    ) {
      return source;
    }
  }

  const line = `export { ${ctx.tableExport}, type ${ctx.newRowTypeName}, type ${ctx.rowTypeName} } from "${targetModule}";`;
  return `${source.trimEnd()}\n${line}\n`;
}

export function wirePermissionsFile(source: string, ctx: WiringContext): string {
  let next = source;
  const labels = buildModuleLabels("zh-CN", ctx.labels);

  // 1. Wire PERMISSIONS constants via AST object literal
  {
    const sf = parseTsSource(next, "packages/shared/src/permissions.ts");
    const permInit = findVariableInitializer(sf, "PERMISSIONS");
    if (!permInit || !ts.isObjectLiteralExpression(permInit)) {
      throw new Error("Could not locate PERMISSIONS object in packages/shared/src/permissions.ts");
    }

    const existingKeys = new Set<string>();
    for (const prop of permInit.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const key = getPropertyKeyText(prop.name);
        if (key) existingKeys.add(key);
      }
    }

    const additions: string[] = [];
    if (!existingKeys.has(ctx.groupUpper)) {
      additions.push(`  ${ctx.groupUpper}: "${ctx.group}",`);
    }
    const permEntries: Array<[string, string]> = [
      [`${ctx.permissionConstBase}_LIST`, `${ctx.permissionPrefix}:list`],
      [`${ctx.permissionConstBase}_CREATE`, `${ctx.permissionPrefix}:create`],
      [`${ctx.permissionConstBase}_UPDATE`, `${ctx.permissionPrefix}:update`],
      [`${ctx.permissionConstBase}_DELETE`, `${ctx.permissionPrefix}:delete`],
    ];
    for (const [key, value] of permEntries) {
      if (!existingKeys.has(key)) {
        additions.push(`  ${key}: "${value}",`);
      }
    }

    if (additions.length > 0) {
      next = insertBeforeClosingToken(next, permInit.getEnd() - 1, additions.join("\n"));
    }
  }

  // 2. Wire PERMISSION_CATALOG (parent DIR before child MENU & ACTION, grouped per DIR) via AST array
  {
    const sf = parseTsSource(next, "packages/shared/src/permissions.ts");
    const catalogInit = findVariableInitializer(sf, "PERMISSION_CATALOG");
    if (!catalogInit || !ts.isArrayLiteralExpression(catalogInit)) {
      throw new Error(
        "Could not locate PERMISSION_CATALOG array in packages/shared/src/permissions.ts",
      );
    }

    interface CatalogNodeInfo {
      readonly node: ts.ObjectLiteralExpression;
      readonly codeExpr: string;
      readonly parentCodeExpr: string;
      readonly typeExpr: string;
      readonly sortOrder: number;
    }

    const entries: CatalogNodeInfo[] = [];
    for (const elem of catalogInit.elements) {
      if (!ts.isObjectLiteralExpression(elem)) continue;
      const codeProp = findObjectLiteralProperty(elem, "code");
      const parentProp = findObjectLiteralProperty(elem, "parentCode");
      const typeProp = findObjectLiteralProperty(elem, "type");
      const sortProp = findObjectLiteralProperty(elem, "sortOrder");
      const sortNum =
        sortProp && ts.isNumericLiteral(unwrapExpression(sortProp.initializer))
          ? Number((unwrapExpression(sortProp.initializer) as ts.NumericLiteral).text)
          : 0;
      entries.push({
        node: elem,
        codeExpr: codeProp ? codeProp.initializer.getText(sf).trim() : "",
        parentCodeExpr: parentProp ? parentProp.initializer.getText(sf).trim() : "",
        typeExpr: typeProp ? typeProp.initializer.getText(sf).trim() : "",
        sortOrder: sortNum,
      });
    }

    const groupCodeExpr = `PERMISSIONS.${ctx.groupUpper}`;
    const listCodeExpr = `PERMISSIONS.${ctx.permissionConstBase}_LIST`;
    const existingCodes = new Set(entries.map((entry) => entry.codeExpr));
    const dirIndex = entries.findIndex((entry) => entry.codeExpr === groupCodeExpr);

    const buildMenuAndActions = (menuSortOrder: number): string => {
      const blocks: string[] = [];
      if (!existingCodes.has(listCodeExpr)) {
        blocks.push(`  {
    code: PERMISSIONS.${ctx.permissionConstBase}_LIST,
    parentCode: PERMISSIONS.${ctx.groupUpper},
    name: ${JSON.stringify(ctx.labels["zh-CN"])},
    type: PERMISSION_TYPES.MENU,
    routeKey: "${ctx.routePath}",
    icon: "layers",
    sortOrder: ${menuSortOrder},
  },`);
      }
      const actionSpecs: Array<[string, string, number]> = [
        ["CREATE", labels.create, 10],
        ["UPDATE", labels.edit, 20],
        ["DELETE", labels.remove, 30],
      ];
      for (const [suffix, actionName, sortOrder] of actionSpecs) {
        const codeKey = `${ctx.permissionConstBase}_${suffix}`;
        if (!existingCodes.has(`PERMISSIONS.${codeKey}`)) {
          blocks.push(`  {
    code: PERMISSIONS.${codeKey},
    parentCode: PERMISSIONS.${ctx.permissionConstBase}_LIST,
    name: ${JSON.stringify(actionName)},
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: ${sortOrder},
  },`);
        }
      }
      return blocks.join("\n");
    };

    if (dirIndex === -1) {
      const maxDirSort = entries
        .filter((entry) => entry.typeExpr === "PERMISSION_TYPES.DIR")
        .reduce((max, entry) => Math.max(max, entry.sortOrder), 0);
      const dirBlock = `  {
    code: PERMISSIONS.${ctx.groupUpper},
    parentCode: null,
    name: ${JSON.stringify(ctx.groupLabels["zh-CN"])},
    type: PERMISSION_TYPES.DIR,
    routeKey: "/${ctx.group}",
    icon: "folder",
    sortOrder: ${maxDirSort + 10},
  },`;
      const childrenBlock = buildMenuAndActions(10);
      const blockToInsert = childrenBlock ? `${dirBlock}\n${childrenBlock}` : dirBlock;
      next = insertBeforeClosingToken(next, catalogInit.getEnd() - 1, blockToInsert);
    } else {
      const nextDirEntry = entries
        .slice(dirIndex + 1)
        .find((entry) => entry.typeExpr === "PERMISSION_TYPES.DIR");

      const groupEntries = nextDirEntry
        ? entries.slice(dirIndex, entries.indexOf(nextDirEntry))
        : entries.slice(dirIndex);
      const maxChildSort = groupEntries
        .filter((entry) => entry.parentCodeExpr === groupCodeExpr)
        .reduce((max, entry) => Math.max(max, entry.sortOrder), 0);

      const childrenBlock = buildMenuAndActions(maxChildSort + 10);
      if (childrenBlock.length > 0) {
        if (nextDirEntry) {
          const lineStart = next.lastIndexOf("\n", nextDirEntry.node.getStart(sf));
          const insertPos = lineStart === -1 ? nextDirEntry.node.getStart(sf) : lineStart + 1;
          next = `${next.slice(0, insertPos)}${childrenBlock}\n${next.slice(insertPos)}`;
        } else {
          next = insertBeforeClosingToken(next, catalogInit.getEnd() - 1, childrenBlock);
        }
      }
    }
  }

  // 3. Wire AUDIT_ACTION_MODULES via AST array
  {
    const sf = parseTsSource(next, "packages/shared/src/permissions.ts");
    const auditInit = findVariableInitializer(sf, "AUDIT_ACTION_MODULES");
    if (auditInit && ts.isArrayLiteralExpression(auditInit)) {
      const auditPrefix = `${ctx.permissionPrefix}:`;
      const alreadyPresent = auditInit.elements.some((elem) => {
        if (!ts.isObjectLiteralExpression(elem)) return false;
        const valProp = findObjectLiteralProperty(elem, "value");
        const valExpr = valProp ? unwrapExpression(valProp.initializer) : null;
        return Boolean(valExpr && ts.isStringLiteral(valExpr) && valExpr.text === auditPrefix);
      });
      if (!alreadyPresent) {
        next = insertBeforeClosingToken(
          next,
          auditInit.getEnd() - 1,
          `  { label: ${JSON.stringify(ctx.labels["zh-CN"])}, value: ${JSON.stringify(auditPrefix)} },`,
        );
      }
    }
  }

  return next;
}

function findMessagesExport(sourceFile: ts.SourceFile) {
  const declaration = sourceFile.statements.find(ts.isExportAssignment);
  const messages = declaration && unwrapExpression(declaration.expression);
  if (!declaration || !messages || !ts.isObjectLiteralExpression(messages)) {
    throw new Error("Expected a default export with a messages object");
  }
  return { declaration, messages };
}

export function wireAdminMessagesIndex(source: string, ctx: WiringContext): string {
  const sourceFile = parseTsSource(source);
  const { declaration, messages } = findMessagesExport(sourceFile);
  const module = `./${ctx.kebabPlural}`;
  const registered = messages.properties.some(
    (property) => property.name && getPropertyKeyText(property.name) === ctx.camelPlural,
  );

  const imported = sourceFile.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === module &&
      statement.importClause?.name?.text === ctx.camelPlural,
  );
  if (registered && !imported) {
    throw new Error(`The Admin messages namespace "${ctx.camelPlural}" already exists`);
  }
  if (registered) return source;

  const next = insertBeforeClosingToken(source, messages.getEnd() - 1, `  ${ctx.camelPlural},`);
  if (imported) return next;
  const position = declaration.getStart(sourceFile);
  return `${next.slice(0, position)}import ${ctx.camelPlural} from "${module}";

${next.slice(position)}`;
}

function searchKeywordKey(ctx: WiringContext): string {
  return `kw${ctx.pascalPlural}`;
}

export function wireAdminSearchMessages(source: string, ctx: WiringContext): string {
  const { messages } = findMessagesExport(parseTsSource(source));
  const key = searchKeywordKey(ctx);
  if (findObjectLiteralProperty(messages, key)) return source;
  return insertBeforeClosingToken(
    source,
    messages.getEnd() - 1,
    `  ${key}: ${JSON.stringify([ctx.kebabPlural, ctx.camelPlural].join(", "))},`,
  );
}

export function wireSharedMessages(
  source: string,
  ctx: WiringContext,
  locale: Exclude<Locale, "zh-CN">,
): string {
  const sourceFile = parseTsSource(source);
  const { messages } = findMessagesExport(sourceFile);
  const permissionValue = findObjectLiteralProperty(messages, "permissions")?.initializer;
  const auditValue = findObjectLiteralProperty(messages, "auditModules")?.initializer;
  const permissions = permissionValue && unwrapExpression(permissionValue);
  const audit = auditValue && unwrapExpression(auditValue);
  if (
    !permissions ||
    !ts.isObjectLiteralExpression(permissions) ||
    !audit ||
    !ts.isObjectLiteralExpression(audit)
  ) {
    throw new Error("Expected permissions and auditModules objects in shared messages");
  }

  const label = ctx.labels[locale];
  const actions = buildModuleLabels(locale, ctx.labels);
  const entries: Array<[string, string]> = [
    [ctx.groupUpper, ctx.groupLabels[locale]],
    [`${ctx.permissionConstBase}_LIST`, label],
    [`${ctx.permissionConstBase}_CREATE`, actions.create],
    [`${ctx.permissionConstBase}_UPDATE`, actions.edit],
    [`${ctx.permissionConstBase}_DELETE`, actions.remove],
  ];
  const existing = new Set(
    permissions.properties.flatMap((property) =>
      property.name && ts.isComputedPropertyName(property.name)
        ? [property.name.expression.getText(sourceFile)]
        : [],
    ),
  );
  const additions = entries
    .filter(([key]) => !existing.has(`PERMISSIONS.${key}`))
    .map(([key, value]) => `    [PERMISSIONS.${key}]: ${JSON.stringify(value)},`);
  const auditPrefix = `${ctx.permissionPrefix}:`;
  const next = findObjectLiteralProperty(audit, auditPrefix)
    ? source
    : insertBeforeClosingToken(
        source,
        audit.getEnd() - 1,
        `    ${JSON.stringify(auditPrefix)}: ${JSON.stringify(label)},`,
      );
  return additions.length
    ? insertBeforeClosingToken(next, permissions.getEnd() - 1, additions.join("\n"))
    : next;
}

export function wireApiAppFile(source: string, ctx: WiringContext): string {
  let next = source;
  const routeFactory = `create${ctx.pascalPlural}Route`;
  const moduleSpecifier = `./modules/${ctx.kebabPlural}/route`;

  // 1. Add route import after the last top-level import declaration
  {
    const sf = parseTsSource(next, "apps/api/src/app.ts");
    const imports = sf.statements.filter(ts.isImportDeclaration);
    const hasImport = imports.some(
      (decl) =>
        ts.isStringLiteral(decl.moduleSpecifier) && decl.moduleSpecifier.text === moduleSpecifier,
    );

    if (!hasImport) {
      const lastImport = imports[imports.length - 1];
      if (!lastImport) {
        throw new Error("Could not locate import declarations in apps/api/src/app.ts");
      }
      const importLine = `import { ${routeFactory} } from "${moduleSpecifier}";`;
      const insertPos = lastImport.getEnd();
      next = `${next.slice(0, insertPos)}\n${importLine}${next.slice(insertPos)}`;
    }
  }

  // 2. Append `app.route("/", createXxxRoute(runtime));` before closing brace of `mountOpenApiRoutes`
  {
    const sf = parseTsSource(next, "apps/api/src/app.ts");
    const mountFn = sf.statements.find(
      (stmt): stmt is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(stmt) && stmt.name?.text === "mountOpenApiRoutes",
    );
    if (!mountFn?.body) {
      throw new Error("Could not locate mountOpenApiRoutes in apps/api/src/app.ts");
    }
    const bodyText = mountFn.body.getText(sf);
    if (!bodyText.includes(`${routeFactory}(runtime)`)) {
      next = insertBeforeClosingToken(
        next,
        mountFn.body.getEnd() - 1,
        `  app.route("/", ${routeFactory}(runtime));`,
      );
    }
  }

  return next;
}

export function wireAdminMenuFile(source: string, ctx: WiringContext): string {
  let next = source;
  const iconName = "Layers01Icon";

  // 1. Ensure Layers01Icon import exists in `@hugeicons/core-free-icons` import declaration
  {
    const sf = parseTsSource(next, "apps/admin/src/lib/menu.ts");
    const iconImport = sf.statements.find(
      (stmt): stmt is ts.ImportDeclaration =>
        ts.isImportDeclaration(stmt) &&
        ts.isStringLiteral(stmt.moduleSpecifier) &&
        stmt.moduleSpecifier.text === "@hugeicons/core-free-icons",
    );
    const namedBindings = iconImport?.importClause?.namedBindings;
    if (namedBindings && ts.isNamedImports(namedBindings)) {
      const alreadyImported = namedBindings.elements.some((el) => el.name.text === iconName);
      if (!alreadyImported) {
        const closeBracePos = namedBindings.getEnd() - 1;
        next = insertBeforeClosingToken(next, closeBracePos, `  ${iconName},`);
      }
    }
  }

  // 2. Wire MENU_LEAF_KEYWORDS
  {
    const sf = parseTsSource(next, "apps/admin/src/lib/menu.ts");
    const kwInit = findVariableInitializer(sf, "MENU_LEAF_KEYWORDS");
    if (!kwInit || !ts.isObjectLiteralExpression(kwInit)) {
      throw new Error("Could not locate MENU_LEAF_KEYWORDS object in apps/admin/src/lib/menu.ts");
    }
    if (!findObjectLiteralProperty(kwInit, ctx.routePath)) {
      next = insertBeforeClosingToken(
        next,
        kwInit.getEnd() - 1,
        `  "${ctx.routePath}": "${searchKeywordKey(ctx)}",`,
      );
    }
  }

  // 3. Wire MENU_LEAF_ICONS
  {
    const sf = parseTsSource(next, "apps/admin/src/lib/menu.ts");
    const iconsInit = findVariableInitializer(sf, "MENU_LEAF_ICONS");
    if (!iconsInit || !ts.isObjectLiteralExpression(iconsInit)) {
      throw new Error("Could not locate MENU_LEAF_ICONS object in apps/admin/src/lib/menu.ts");
    }
    if (!findObjectLiteralProperty(iconsInit, ctx.routePath)) {
      next = insertBeforeClosingToken(
        next,
        iconsInit.getEnd() - 1,
        `  "${ctx.routePath}": ${iconName},`,
      );
    }
  }

  return next;
}

export function wireAdminQueryKeysFile(source: string, ctx: WiringContext): string {
  const sf = parseTsSource(source, "apps/admin/src/lib/query-keys.ts");
  const scopesInit = findVariableInitializer(sf, "INVALIDATE_SCOPES");
  if (!scopesInit || !ts.isObjectLiteralExpression(scopesInit)) {
    throw new Error(
      "Could not locate INVALIDATE_SCOPES object in apps/admin/src/lib/query-keys.ts",
    );
  }
  if (findObjectLiteralProperty(scopesInit, ctx.camelPlural)) {
    return source;
  }

  const entry = `  ${ctx.camelPlural}: [\n    ["get", "${ctx.apiBasePath}"],\n    ["get", "${ctx.apiBasePath}/{id}"],\n  ],`;
  return insertBeforeClosingToken(source, scopesInit.getEnd() - 1, entry);
}
