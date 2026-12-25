import type {
  AuthzSnapshot,
  ExportBizType,
  ExportColumnMapping,
  PermissionCode,
} from "@tenson/shared";
import type { RegionalPreferences } from "@tenson/shared/i18n";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import type { ExcelColumnDef } from "../excel";
import type { ExportId, ExportRequest } from "./schema";

export interface ExportRow {
  readonly id: ExportId;
}

export interface ExportEndpoint<
  TFilters = Record<string, unknown>,
  TId extends ExportId = ExportId,
> {
  readonly path: string;
  readonly tag: string;
  readonly bizType: ExportBizType;
  readonly permission: PermissionCode;
  readonly pageColumns: ExportColumnMapping;
  readonly requestSchema: z.ZodType<ExportRequest<TFilters, TId>>;
}

export interface ExportDefinition<
  TFilters = Record<string, unknown>,
  TRow extends ExportRow = ExportRow,
> extends ExportEndpoint<TFilters, TRow["id"]> {
  readonly dictCodes: readonly string[];
  readonly presentation: (preferences: RegionalPreferences) => {
    readonly sheetName: string;
    readonly columns: readonly ExcelColumnDef<TRow>[];
    readonly buildFileName: (now?: Date) => string;
  };
  /** Count distinct primary keys after applying the same filters, Data Scope and selection as iterateBatches. */
  readonly countRows: (
    filters: TFilters,
    actor: AuthzSnapshot,
    selectedIds?: readonly TRow["id"][],
  ) => Promise<number>;
  readonly iterateBatches: (
    filters: TFilters,
    actor: AuthzSnapshot,
    options?: {
      readonly batchSize?: number;
      readonly selectedIds?: readonly TRow["id"][];
      readonly preferences?: RegionalPreferences;
    },
  ) => AsyncGenerator<readonly TRow[]>;
}

export type AnyExportDefinition = ExportDefinition;

/** HTTP 和 Worker 都从提交时的页面列展开，值、脱敏和字典规则只取自模块标准列。 */
export function resolveExportPresentation(
  definition: AnyExportDefinition,
  preferences: RegionalPreferences,
  scope: ExportRequest<unknown>["columns"],
) {
  const presentation = definition.presentation(preferences);
  if (scope.kind === "standard") return presentation;

  const standard = new Map(presentation.columns.map((column) => [column.key, column]));
  const columns = new Map<string, ExcelColumnDef<ExportRow>>();
  for (const pageId of scope.ids) {
    if (!Object.hasOwn(definition.pageColumns, pageId))
      throw DomainError.badRequest("errors.invalidInput");
    for (const key of definition.pageColumns[pageId]!) {
      const column = standard.get(key);
      if (!column) throw DomainError.badRequest("errors.invalidInput");
      // Map 的同键写入不改变第一次出现的位置。
      columns.set(key, column);
    }
  }
  if (!columns.size) throw DomainError.badRequest("errors.invalidInput");
  return { ...presentation, columns: [...columns.values()] };
}

export function defineExportDefinition<TFilters, TRow extends ExportRow>(
  definition: ExportDefinition<TFilters, TRow>,
): AnyExportDefinition {
  return definition as unknown as AnyExportDefinition;
}

export interface ExportDefinitionRegistry {
  register: <TFilters, TRow extends ExportRow>(
    definition: ExportDefinition<TFilters, TRow>,
  ) => void;
  has: (bizType: ExportBizType) => boolean;
  get: (bizType: ExportBizType) => AnyExportDefinition | undefined;
  list: () => readonly AnyExportDefinition[];
}

/**
 * Typed registry of domain export definitions shared between synchronous HTTP streaming exports
 * and asynchronous BullMQ Export Job workers. Keeps `modules/exports` decoupled from specific
 * business domains (`users`, `audit-logs`, etc.).
 */
export function createExportDefinitionRegistry(
  initialDefinitions: readonly AnyExportDefinition[] = [],
): ExportDefinitionRegistry {
  const definitions = new Map<ExportBizType, AnyExportDefinition>();

  function register<TFilters, TRow extends ExportRow>(
    definition: ExportDefinition<TFilters, TRow>,
  ): void {
    if (definition.bizType.trim().length === 0 || definition.bizType.includes("\0")) {
      throw new Error(
        `Invalid export bizType "${definition.bizType}": must be non-empty and must not contain NUL bytes`,
      );
    }
    if (definitions.has(definition.bizType)) {
      throw new Error(
        `Export definition for bizType "${definition.bizType}" is already registered`,
      );
    }
    definitions.set(definition.bizType, defineExportDefinition(definition));
  }

  for (const definition of initialDefinitions) {
    register(definition);
  }

  return {
    register,
    has(bizType: ExportBizType): boolean {
      return definitions.has(bizType);
    },
    get(bizType: ExportBizType): AnyExportDefinition | undefined {
      return definitions.get(bizType);
    },
    list(): readonly AnyExportDefinition[] {
      return Array.from(definitions.values());
    },
  };
}
