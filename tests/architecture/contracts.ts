import ts from "typescript";

import { repoPath } from "./typescript";

interface Contract {
  type: ts.Type;
  name: string;
  derive: string;
  module?: string;
}

function handWritten(type: ts.TypeNode): boolean {
  if (ts.isTypeLiteralNode(type)) return true;
  if (ts.isParenthesizedTypeNode(type)) return handWritten(type.type);
  if (ts.isTypeReferenceNode(type) && type.typeName.getText() === "Readonly") {
    const item = type.typeArguments?.[0];
    return !!item && handWritten(item);
  }
  return false;
}

function fields(type: ts.Type) {
  if (!(type.flags & ts.TypeFlags.Object) || type.getStringIndexType()) return;
  const names = type.getProperties().map((p) => p.name);
  if (names.length >= 2) return names.sort().join("\0");
}

function apiModule(file: ts.SourceFile) {
  return repoPath(file.fileName).match(/^apps\/api\/src\/modules\/([^/]+)\//u)?.[1];
}

function exported(node: ts.Statement) {
  return (
    ts.canHaveModifiers(node) && node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  );
}

function* schemas(source: ts.SourceFile, checker: ts.TypeChecker): Generator<Contract> {
  const path = repoPath(source.fileName);
  const module = apiModule(source);
  const database = path.startsWith("packages/db/src/schema/");
  const client = path === "packages/api-client/src/generated/schema.d.ts";
  if (!module && !database && !client) return;

  const statements = source.statements.filter(exported);
  const aliases = new Map(
    statements
      .filter((s): s is ts.TypeAliasDeclaration => database && ts.isTypeAliasDeclaration(s))
      .map((node) => [checker.getTypeAtLocation(node.name), node.name.text]),
  );
  for (const node of statements) {
    if (client && ts.isInterfaceDeclaration(node) && node.name.text === "components") {
      const property = checker.getTypeAtLocation(node.name).getProperty("schemas")!;
      for (const component of checker.getTypeOfSymbol(property).getProperties()) {
        yield {
          type: checker.getTypeOfSymbol(component),
          name: component.name,
          derive: `ApiComponents["schemas"]["${component.name}"]`,
        };
      }
    }
    if (!ts.isVariableStatement(node)) continue;
    for (const declaration of node.declarationList.declarations) {
      const name = declaration.name.getText();
      if (!database && !name.endsWith("Schema")) continue;
      const schema = checker.getTypeAtLocation(declaration.name);
      for (const key of database ? ["$inferSelect", "$inferInsert"] : ["_output", "_input"]) {
        const property = schema.getProperty(key);
        if (!property) continue;
        const type = checker.getTypeOfSymbol(property);
        if (database) {
          const row = aliases.get(type);
          yield {
            type,
            name: row ?? name,
            derive: row ? "schema." + row : `typeof schema.${name}.${key}`,
          };
        } else {
          yield {
            type,
            module,
            name: name.slice(0, -"Schema".length),
            derive: `z.${key.slice(1)}<typeof ${name}>`,
          };
        }
      }
    }
  }
}

// User 查询层对外沿用的两个业务名称与 Schema 名称不同。
const userQueries = new Map([
  ["UserFilterInput", "userExportQuery"],
  ["ListUsersInput", "userListQuery"],
]);

export function checkContracts(program: ts.Program, app: "api" | "admin") {
  const checker = program.getTypeChecker();
  const files = program
    .getSourceFiles()
    .filter((file) => !file.fileName.includes("/node_modules/"));
  const contracts = files.flatMap((file) => [...schemas(file, checker)]);
  const byFields = Map.groupBy(contracts, (c) => fields(c.type));
  const errors: string[] = [];
  const review: string[] = [];
  for (const source of files) {
    const file = repoPath(source.fileName);
    if (!file.startsWith(`apps/${app}/src/`)) continue;
    const module = apiModule(source);
    for (const node of source.statements) {
      if (
        !ts.isInterfaceDeclaration(node) &&
        !(ts.isTypeAliasDeclaration(node) && handWritten(node.type))
      )
        continue;
      if (
        node.typeParameters ||
        !exported(node) ||
        (ts.isInterfaceDeclaration(node) && !node.members.length)
      )
        continue;
      const type = checker.getTypeAtLocation(node.name);
      const key = fields(type);
      if (!key) continue;
      // 同形不代表同一业务契约。仅在身份一致时阻断，其余留给审查。
      const matches = byFields
        .get(key)
        ?.filter(
          (c) =>
            (!c.module || c.module === module) &&
            checker.isTypeAssignableTo(type, c.type) &&
            checker.isTypeAssignableTo(c.type, type),
        );
      if (!matches?.length) continue;
      const name = node.name.text;
      const confirmed = matches.find(
        (c) =>
          c.name.toLowerCase() === name.toLowerCase() ||
          (c.module === "users" && userQueries.get(name) === c.name),
      );
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      const message = `${file}:${line + 1} — ${name}`;
      if (confirmed) errors.push(`${message} 请复用 ${confirmed.derive}`);
      else review.push(`${message} 与 ${matches[0]!.derive} 同形，请核对业务语义`);
    }
  }
  return { errors, review };
}
