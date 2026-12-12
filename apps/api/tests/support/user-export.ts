import ExcelJS from "exceljs";

import type { TestSession } from "./harness";

export function exportFilteredUsers(
  session: TestSession,
  filters: Record<string, unknown> = {},
  headers?: Record<string, string>,
) {
  return session.json(
    "/api/users/export",
    "POST",
    { filters, rows: { kind: "filtered" }, columns: { kind: "standard" } },
    headers,
  );
}

export function exportSelectedUsers(
  session: TestSession,
  ids: readonly string[],
  filters: Record<string, unknown> = {},
  headers?: Record<string, string>,
) {
  return session.json(
    "/api/users/export",
    "POST",
    { filters, rows: { kind: "selected", ids }, columns: { kind: "standard" } },
    headers,
  );
}

export async function parseXlsxResponse(response: Response): Promise<{
  sheetName: string;
  headers: string[];
  rows: string[][];
}> {
  const buffer = Buffer.from(await response.arrayBuffer());
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) {
    throw new Error("Expected at least one worksheet in exported .xlsx");
  }

  const allRows: string[][] = [];
  sheet.eachRow((row) => {
    const values: string[] = [];
    for (let col = 1; col <= sheet.columnCount; col += 1) {
      const val = row.getCell(col).value;
      if (val === null || val === undefined) {
        values.push("");
      } else if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
        values.push(String(val));
      } else if (val instanceof Date) {
        values.push(val.toISOString());
      } else {
        values.push(JSON.stringify(val));
      }
    }
    allRows.push(values);
  });

  const [headers = [], ...rows] = allRows;
  return { headers, rows, sheetName: sheet.name };
}
