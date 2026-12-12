import type { Download } from "@playwright/test";
import ExcelJS from "exceljs";

export async function readWorkbook(download: Download) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(await download.path());
  return workbook;
}

export async function readExportWorkbook(download: Download) {
  const [sheet] = (await readWorkbook(download)).worksheets;
  if (!sheet) throw new Error("Expected a worksheet in the exported workbook");

  // 空单元格也占据导出列，按固定列宽读取才能发现值错列。
  const records: string[][] = [];
  sheet.eachRow((row) => {
    records.push(
      Array.from({ length: sheet.columnCount }, (_, index) => row.getCell(index + 1).text),
    );
  });
  const [headers = [], ...rows] = records;
  return { sheetName: sheet.name, headers, rows };
}
