import type { Locale } from "@workspace/shared/i18n";
import {
  IndentationText,
  Node,
  Project,
  SyntaxKind,
  type Expression,
  type ObjectLiteralExpression,
  type SourceFile,
} from "ts-morph";

import { buildModuleLabels, type LocalizedLabels } from "./localization";
import type { ModuleNaming } from "./naming";

export interface WiringContext extends Pick<
  ModuleNaming,
  | "kebabSingular"
  | "kebabPlural"
  | "camelSingular"
  | "camelPlural"
  | "pascalSingular"
  | "pascalPlural"
> {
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

// All edits stay in memory until the scaffolder has validated the full plan.
function parse(source: string) {
  const project = new Project({
    useInMemoryFileSystem: true,
    manipulationSettings: { indentationText: IndentationText.TwoSpaces, useTrailingCommas: true },
  });
  return project.createSourceFile("module.ts", source);
}

function literal(expr: Expression): Expression {
  while (
    Node.isAsExpression(expr) ||
    Node.isSatisfiesExpression(expr) ||
    Node.isParenthesizedExpression(expr)
  ) {
    expr = expr.getExpression();
  }
  return expr;
}

function variable(file: SourceFile, name: string) {
  return literal(file.getVariableDeclarationOrThrow(name).getInitializerOrThrow());
}

function property(obj: ObjectLiteralExpression, key: string) {
  const prop = obj.getProperty(key);
  return Node.isPropertyAssignment(prop) ? literal(prop.getInitializerOrThrow()) : undefined;
}

function addProperty(obj: ObjectLiteralExpression, name: string, initializer: string) {
  if (!obj.getProperty(name)) obj.addPropertyAssignment({ name, initializer });
}

function messagesObject(file: SourceFile) {
  return literal(
    file.getExportAssignmentOrThrow((d) => !d.isExportEquals()).getExpression(),
  ).asKindOrThrow(SyntaxKind.ObjectLiteralExpression);
}

export function wireSchemaIndex(source: string, ctx: WiringContext) {
  const file = parse(source);
  const moduleSpecifier = `./${ctx.kebabPlural}`;
  if (!file.getExportDeclaration((d) => d.getModuleSpecifierValue() === moduleSpecifier)) {
    file.addExportDeclaration({
      moduleSpecifier,
      namedExports: [
        ctx.tableExport,
        { name: ctx.newRowTypeName, isTypeOnly: true },
        { name: ctx.rowTypeName, isTypeOnly: true },
      ],
    });
  }
  return file.getFullText();
}

export function wirePermissionRegistryIndex(source: string, ctx: WiringContext) {
  const file = parse(source);
  const moduleExport = `${ctx.camelPlural}PermissionModule`;
  const moduleSpecifier = `./${ctx.kebabPlural}`;

  if (!file.getImportDeclaration(moduleSpecifier)) {
    file.addImportDeclaration({
      moduleSpecifier,
      namedImports: [moduleExport],
    });
  }

  const coreModules = variable(file, "CORE_PERMISSION_MODULES").asKindOrThrow(
    SyntaxKind.ArrayLiteralExpression,
  );
  if (!coreModules.getElements().some((element) => element.getText() === moduleExport)) {
    coreModules.addElement(moduleExport);
  }

  if (!file.getExportDeclaration(moduleSpecifier)) {
    file.addExportDeclaration({
      moduleSpecifier,
      namedExports: [moduleExport],
    });
  }

  return file.getFullText();
}

export function wirePermissionsFile(source: string, ctx: WiringContext) {
  const file = parse(source);
  const labels = buildModuleLabels("zh-CN", ctx.labels);
  const permissions = variable(file, "PERMISSIONS").asKindOrThrow(
    SyntaxKind.ObjectLiteralExpression,
  );
  addProperty(permissions, ctx.groupUpper, JSON.stringify(ctx.group));
  for (const action of ["LIST", "CREATE", "UPDATE", "DELETE"]) {
    addProperty(
      permissions,
      `${ctx.permissionConstBase}_${action}`,
      JSON.stringify(`${ctx.permissionPrefix}:${action.toLowerCase()}`),
    );
  }

  const catalog = variable(file, "PERMISSION_CATALOG").asKindOrThrow(
    SyntaxKind.ArrayLiteralExpression,
  );
  const entries = catalog.getElements().flatMap((entry, index) => {
    if (!Node.isObjectLiteralExpression(entry)) return [];
    const sort = property(entry, "sortOrder");
    return [
      {
        index,
        code: property(entry, "code")?.getText(),
        parent: property(entry, "parentCode")?.getText(),
        directory: property(entry, "type")?.getText() === "PERMISSION_TYPES.DIR",
        sort: Node.isNumericLiteral(sort) ? sort.getLiteralValue() : 0,
      },
    ];
  });
  const existing = new Set(entries.map((entry) => entry.code));
  const group = `PERMISSIONS.${ctx.groupUpper}`;
  const base = `PERMISSIONS.${ctx.permissionConstBase}`;
  const list = `${base}_LIST`;
  const dir = entries.find((entry) => entry.code === group);
  // The catalog is ordered by directory. Keep the menu and all its actions before the next directory.
  const nextDir = dir && entries.find((entry) => entry.directory && entry.index > dir.index);
  const children = entries.filter((entry) => entry.parent === group);
  const directories = entries.filter((entry) => entry.directory);
  const additions: string[] = [];
  if (!dir) {
    additions.push(
      `{ code: ${group}, parentCode: null, name: ${JSON.stringify(ctx.groupLabels["zh-CN"])}, type: PERMISSION_TYPES.DIR, routeKey: "/${ctx.group}", icon: "folder", sortOrder: ${Math.max(0, ...directories.map((d) => d.sort)) + 10} }`,
    );
  }
  if (!existing.has(list)) {
    additions.push(
      `{ code: ${list}, parentCode: ${group}, name: ${JSON.stringify(ctx.labels["zh-CN"])}, type: PERMISSION_TYPES.MENU, routeKey: "${ctx.routePath}", icon: "layers", sortOrder: ${Math.max(0, ...children.map((c) => c.sort)) + 10} }`,
    );
  }
  for (const [suffix, label, sort] of [
    ["CREATE", labels.create, 10],
    ["UPDATE", labels.edit, 20],
    ["DELETE", labels.remove, 30],
  ] as const) {
    const code = `${base}_${suffix}`;
    if (!existing.has(code)) {
      additions.push(
        `{ code: ${code}, parentCode: ${list}, name: ${JSON.stringify(label)}, type: PERMISSION_TYPES.ACTION, routeKey: null, icon: null, sortOrder: ${sort} }`,
      );
    }
  }
  if (additions.length) {
    catalog.insertElements(nextDir?.index ?? catalog.getElements().length, additions, {
      useNewLines: true,
    });
  }

  const audit = variable(file, "AUDIT_ACTION_MODULES").asKindOrThrow(
    SyntaxKind.ArrayLiteralExpression,
  );
  const prefix = ctx.permissionPrefix + ":";
  if (
    !audit
      .getElements()
      .some(
        (e) =>
          Node.isObjectLiteralExpression(e) &&
          property(e, "value")?.asKind(SyntaxKind.StringLiteral)?.getLiteralValue() === prefix,
      )
  ) {
    audit.addElement(
      `{ label: ${JSON.stringify(ctx.labels["zh-CN"])}, value: ${JSON.stringify(prefix)} }`,
    );
  }
  return file.getFullText();
}

export function wireAdminMessagesIndex(source: string, ctx: WiringContext) {
  const file = parse(source);
  const messages = messagesObject(file);
  const moduleSpecifier = `./${ctx.kebabPlural}`;
  const imported =
    file.getImportDeclaration(moduleSpecifier)?.getDefaultImport()?.getText() === ctx.camelPlural;
  if (messages.getProperty(ctx.camelPlural)) {
    if (!imported) {
      throw new Error(`The Admin messages namespace "${ctx.camelPlural}" already exists`);
    }
    return source;
  }
  if (!imported) file.addImportDeclaration({ moduleSpecifier, defaultImport: ctx.camelPlural });
  messages.addShorthandPropertyAssignment({ name: ctx.camelPlural });
  return file.getFullText();
}

function searchKeywordKey(ctx: WiringContext) {
  return `kw${ctx.pascalPlural}`;
}

export function wireAdminSearchMessages(source: string, ctx: WiringContext) {
  const file = parse(source);
  addProperty(
    messagesObject(file),
    searchKeywordKey(ctx),
    JSON.stringify([ctx.kebabPlural, ctx.camelPlural].join(", ")),
  );
  return file.getFullText();
}

export function wireSharedMessages(source: string, ctx: WiringContext, locale: Locale) {
  const file = parse(source);
  const messages = messagesObject(file);
  const permissions = property(messages, "permissions");
  const audit = property(messages, "auditModules");
  if (!Node.isObjectLiteralExpression(permissions) || !Node.isObjectLiteralExpression(audit))
    throw new Error("Expected permissions and auditModules objects in shared messages");
  const label = ctx.labels[locale];
  const actions = buildModuleLabels(locale, ctx.labels);
  const entries = [
    [ctx.groupUpper, ctx.groupLabels[locale]],
    [ctx.permissionConstBase + "_LIST", label],
    [ctx.permissionConstBase + "_CREATE", actions.create],
    [ctx.permissionConstBase + "_UPDATE", actions.edit],
    [ctx.permissionConstBase + "_DELETE", actions.remove],
  ] as const;
  for (const [key, value] of entries)
    addProperty(permissions, `[PERMISSIONS.${key}]`, JSON.stringify(value));
  addProperty(audit, JSON.stringify(ctx.permissionPrefix + ":"), JSON.stringify(label));
  return file.getFullText();
}

export function wireApiRouteRegistry(source: string, ctx: WiringContext) {
  const file = parse(source);
  const routeFactory = `create${ctx.pascalPlural}Route`;
  const contracts = `${ctx.camelPlural}RouteContracts`;
  const moduleSpecifier = `./modules/${ctx.kebabPlural}/route`;
  const groups = variable(file, "routeGroups").asKindOrThrow(SyntaxKind.ArrayLiteralExpression);
  if (
    !groups
      .getElements()
      .some(
        (e) =>
          Node.isObjectLiteralExpression(e) && property(e, "contracts")?.getText() === contracts,
      )
  ) {
    groups.addElement(`{ contracts: ${contracts}, bind: ${routeFactory} }`);
  }
  if (!file.getImportDeclaration(moduleSpecifier))
    file.addImportDeclaration({ moduleSpecifier, namedImports: [routeFactory, contracts] });
  return file.getFullText();
}

export function wireAdminMenuFile(source: string, ctx: WiringContext) {
  const file = parse(source);
  const iconName = "Layers01Icon";
  const icons = file.getImportDeclarationOrThrow("@hugeicons/core-free-icons");
  if (!icons.getNamedImports().some((i) => i.getName() === iconName))
    icons.addNamedImport(iconName);
  const key = JSON.stringify(ctx.routePath);
  addProperty(
    variable(file, "MENU_LEAF_KEYWORDS").asKindOrThrow(SyntaxKind.ObjectLiteralExpression),
    key,
    JSON.stringify(searchKeywordKey(ctx)),
  );
  addProperty(
    variable(file, "MENU_LEAF_ICONS").asKindOrThrow(SyntaxKind.ObjectLiteralExpression),
    key,
    iconName,
  );
  return file.getFullText();
}

export function wireAdminQueryKeysFile(source: string, ctx: WiringContext) {
  const file = parse(source);
  const scopes = variable(file, "INVALIDATE_SCOPES").asKindOrThrow(
    SyntaxKind.ObjectLiteralExpression,
  );
  addProperty(
    scopes,
    ctx.camelPlural,
    JSON.stringify([
      ["get", ctx.apiBasePath],
      ["get", ctx.apiBasePath + "/{id}"],
    ]),
  );
  return file.getFullText();
}
