import { exportMaxRowsSetting } from "@workspace/shared/settings";

import { DomainError } from "../../lib/errors";
import { resolveStrictSetting, type SettingsReader } from "../settings/reader";

export function resolveExportMaxRows(settings: SettingsReader): Promise<number> {
  return resolveStrictSetting(settings, exportMaxRowsSetting);
}

export function assertExportRowsWithinLimit(rows: number, maxRows: number): void {
  if (maxRows > 0 && rows > maxRows) {
    throw DomainError.badRequest("errors.exportQuotaExceeded", { rows, maxRows });
  }
}
