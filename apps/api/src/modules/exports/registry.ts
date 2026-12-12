import type { AuthzSnapshot, ExportBizType, PermissionCode } from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";
import type { z } from "zod";

import type { ExcelColumnDef } from "../excel";
import type { ExportRequest } from "./schema";

export interface ExportEndpoint<TFilters = Record<string, unknown>> {
  readonly path: string;
  readonly tag: string;
  readonly bizType: ExportBizType;
  readonly permission: PermissionCode;
  readonly requestSchema: z.ZodType<ExportRequest<TFilters>>;
}

export interface ExportDefinition<
  TFilters = Record<string, unknown>,
  TRow = unknown,
> extends ExportEndpoint<TFilters> {
  readonly dictCodes: readonly string[];
  readonly presentation: (preferences: RegionalPreferences) => {
    readonly sheetName: string;
    readonly columns: readonly ExcelColumnDef<TRow>[];
    readonly buildFileName: (now?: Date) => string;
  };
  readonly countRows: (filters: TFilters, actor: AuthzSnapshot) => Promise<number>;
  readonly iterateBatches: (
    filters: TFilters,
    actor: AuthzSnapshot,
    options?: { readonly batchSize?: number },
  ) => AsyncGenerator<readonly TRow[]>;
}

export type AnyExportDefinition = ExportDefinition<Record<string, unknown>, unknown>;

export function defineExportDefinition<TFilters, TRow>(
  definition: ExportDefinition<TFilters, TRow>,
): AnyExportDefinition {
  return definition as unknown as AnyExportDefinition;
}

export interface ExportDefinitionRegistry {
  register: <TFilters, TRow>(definition: ExportDefinition<TFilters, TRow>) => void;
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

  function register<TFilters, TRow>(definition: ExportDefinition<TFilters, TRow>): void {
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
