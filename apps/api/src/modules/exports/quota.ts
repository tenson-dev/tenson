import { ERROR_CODES } from "@workspace/shared";
import { exportMaxRowsSetting } from "@workspace/shared/settings";

import { DomainError } from "../../lib/errors";
import type { SettingsReader } from "../settings/reader";

export async function resolveExportMaxRows(settings: SettingsReader): Promise<number> {
  const resolved = await settings.resolve(exportMaxRowsSetting);
  if (resolved.source === "invalid") {
    throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.unavailable");
  }
  return resolved.value;
}

export function assertExportRowsWithinLimit(rows: number, maxRows: number): void {
  if (maxRows > 0 && rows > maxRows) {
    throw DomainError.badRequest("errors.exportQuotaExceeded", { rows, maxRows });
  }
}
