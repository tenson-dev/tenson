import type { Database, FieldCryptoKeyRing } from "@tenson/db";

import {
  type AnyExportDefinition,
  createExportDefinitionRegistry,
  type ExportEndpoint,
} from "../../modules/exports/registry";
import { createExportRoutes } from "../../modules/exports/route";
import { createImportRoutes } from "../../modules/imports/route";
import type { AnyImportDefinition } from "../../modules/imports/service";
import {
  auditLogExportEndpoint,
  createAuditLogExportDefinition,
  createLoginLogExportDefinition,
  loginLogExportEndpoint,
} from "../../modules/logs/export";
import { createUserExportDefinition, userExportEndpoint } from "../../modules/users/export";
import { userImportDefinition } from "../../modules/users/import";

interface ExportDependencies {
  readonly db: Database;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
}

export interface ExcelModule {
  readonly import?: ReturnType<typeof createImportRoutes>;
  readonly export?: {
    readonly endpoint: ExportEndpoint;
    readonly createDefinition: (deps: ExportDependencies) => AnyExportDefinition;
  };
}

export const productionExcelModules = [
  {
    import: createImportRoutes(userImportDefinition),
    export: { endpoint: userExportEndpoint, createDefinition: createUserExportDefinition },
  },
  {
    export: { endpoint: auditLogExportEndpoint, createDefinition: createAuditLogExportDefinition },
  },
  {
    export: { endpoint: loginLogExportEndpoint, createDefinition: createLoginLogExportDefinition },
  },
] satisfies readonly ExcelModule[];

export function createExcelModules(modules: readonly ExcelModule[]) {
  const imports = modules.flatMap((item) => item.import ?? []);
  const exports = modules.flatMap((item) => item.export ?? []);
  const submissions = new Set(
    imports.map(({ submit }) => submit.method.toUpperCase() + " " + submit.path),
  );
  const importDefinitions = new Map<string, AnyImportDefinition>(
    imports.map(({ definition }) => [definition.module, definition]),
  );
  return {
    imports,
    importDefinitions,
    exports: createExportRoutes(exports.map(({ endpoint }) => endpoint)),
    isImport(method: string, path: string) {
      return submissions.has(method + " " + path);
    },
    // 静态 OpenAPI 只读取路由。HTTP 和独立 Worker 各自用本进程的连接创建业务查询。
    createExportRegistry(deps: ExportDependencies) {
      return createExportDefinitionRegistry(exports.map((item) => item.createDefinition(deps)));
    },
  };
}

export type ExcelModules = ReturnType<typeof createExcelModules>;
export const productionExcel = createExcelModules(productionExcelModules);
