import type { AuthzSnapshot } from "@tenson/shared";
import type { RegionalPreferences } from "@tenson/shared/i18n";

import { DomainError } from "../../lib/errors";
import type { AnyExportDefinition } from "./registry";
import type { ExportRequest } from "./schema";

export function createExportReader(
  definition: AnyExportDefinition,
  { filters, rows }: ExportRequest<Record<string, unknown>>,
  actor: AuthzSnapshot,
  preferences: RegionalPreferences,
) {
  const selectedIds = rows.kind === "selected" ? rows.ids : undefined;
  const remaining = new Set(selectedIds);

  return {
    async count() {
      const total = await definition.countRows(filters, actor, selectedIds);
      if (selectedIds && total !== selectedIds.length) {
        throw DomainError.conflict("errors.exportSelectionChanged");
      }
      return total;
    },

    async *batches() {
      for await (const batch of definition.iterateBatches(filters, actor, {
        selectedIds,
        preferences,
      })) {
        // 首次命中后移除主键，后续重复行或未选中的替换行会立即中断正在写入的流。
        if (selectedIds) {
          for (const row of batch) {
            if (!remaining.delete(row.id)) {
              throw DomainError.conflict("errors.exportSelectionChanged");
            }
          }
        }
        yield batch;
      }
    },

    assertComplete(totalRows: number) {
      if (selectedIds && (remaining.size !== 0 || totalRows !== selectedIds.length)) {
        throw DomainError.conflict("errors.exportSelectionChanged");
      }
    },
  };
}
