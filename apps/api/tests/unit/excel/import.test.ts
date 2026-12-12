import ExcelJS from "exceljs";
import { unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { createExcelDictTranslator, readExcelRowsStream } from "../../../src/modules/excel";

async function workbookBuffer(sheet: ExcelJS.Worksheet, order: "first" | "last") {
  const entries = unzipSync(new Uint8Array(await sheet.workbook.xlsx.writeBuffer()));
  const path = "xl/worksheets/sheet1.xml";
  const data = { [path]: entries[path]! };
  delete entries[path];
  return Buffer.from(
    zipSync(order === "first" ? { ...data, ...entries } : { ...entries, ...data }),
  );
}

describe.each(["first", "last"] as const)(
  "Excel import with worksheet XML %s in the archive",
  (order) => {
    const options = {
      requiredHeaders: ["name"],
      headerAliases: new Map([
        ["name", "name"],
        ["姓名", "name"],
        ["氏名", "name"],
      ]),
    };

    it("uses the first declared worksheet even when the second is earlier in the ZIP", async () => {
      const book = new ExcelJS.Workbook();
      const first = book.addWorksheet("Formal");
      first.addRow(["name"]);
      first.getCell("A7").value = "Formal";
      const second = book.addWorksheet("Other");
      second.addRows([["name"], ["Other"]]);
      second.getCell("A10002").numFmt = "@";
      const entries = unzipSync(new Uint8Array(await book.xlsx.writeBuffer()));
      const sheets = {
        "xl/worksheets/sheet2.xml": entries["xl/worksheets/sheet2.xml"]!,
        "xl/worksheets/sheet1.xml": entries["xl/worksheets/sheet1.xml"]!,
      };
      for (const path of Object.keys(sheets)) delete entries[path];
      const buffer = Buffer.from(
        zipSync(order === "first" ? { ...sheets, ...entries } : { ...entries, ...sheets }),
      );
      const parsed = await readExcelRowsStream({ ...options, buffer });
      expect(parsed.rows).toEqual([{ rowNumber: 7, cells: { name: "Formal" } }]);
    });

    it("counts only declared columns, ignoring helper cells but preserving zero, false and original row numbers", async () => {
      const sheet = new ExcelJS.Workbook().addWorksheet();
      sheet.addRow(["other", "other", "", " ＊ ＮＡＭＥ （Ｒｅｑｕｉｒｅｄ）＊ "]);
      sheet.addRow(["only", "auxiliary", "values", "  "]);
      sheet.getRow(17).getCell(4).value = 0;
      sheet.getRow(10_001).getCell(4).value = false;
      const parsed = await readExcelRowsStream({
        ...options,
        buffer: await workbookBuffer(sheet, order),
      });
      expect(parsed.rows).toEqual([
        { rowNumber: 17, cells: { name: "0" } },
        { rowNumber: 10_001, cells: { name: "false" } },
      ]);
    });

    it("reports duplicate aliases before missing columns using the localized header label", async () => {
      const sheet = new ExcelJS.Workbook().addWorksheet();
      sheet.addRow(["姓名", "氏名（必須）"]);
      await expect(
        readExcelRowsStream({
          ...options,
          requiredHeaders: ["name", "email"],
          headerLabels: new Map([["name", "姓名"]]),
          buffer: await workbookBuffer(sheet, order),
        }),
      ).rejects.toMatchObject({
        code: "INVALID_HEADERS",
        messageKey: "errors.excelHeadersDuplicate",
        messageParams: { column: "姓名" },
      });
    });

    it("rejects an actual style-only row after position 10001 before skipping empty rows", async () => {
      const sheet = new ExcelJS.Workbook().addWorksheet();
      sheet.addRow(["氏名（必須）"]);
      sheet.addRow(["Valid"]);
      sheet.getCell("B10002").numFmt = "@";
      await expect(
        readExcelRowsStream({ ...options, buffer: await workbookBuffer(sheet, order) }),
      ).rejects.toMatchObject({ messageKey: "errors.excelRowPositionExceeded" });
    });

    it("checks the raw text of helper cells before trimming or dropping them", async () => {
      const sheet = new ExcelJS.Workbook().addWorksheet();
      sheet.addRow(["姓名", "Note"]);
      sheet.addRow(["", " ".repeat(2_001)]);
      const buffer = await workbookBuffer(sheet, order);
      await expect(readExcelRowsStream({ ...options, buffer })).rejects.toMatchObject({
        messageKey: "errors.excelCellTextLimit",
      });
      await expect(
        readExcelRowsStream({ ...options, buffer, maxCellChars: 2_001, maxTotalChars: 2_006 }),
      ).rejects.toMatchObject({ messageKey: "errors.excelTextLimit" });
    });
  },
);

it("resolves repeated labels of one Dictionary Item, rejects ambiguous labels and gives raw codes priority", () => {
  const first = {
    value: "preferred",
    label: "优先",
    labels: { "zh-CN": "优先", "en-US": "VIP", "ja-JP": "VIP" },
  };
  const second = { value: "other", label: "VIP" };
  const translate = (entries: { value: string; label: string }[]) =>
    createExcelDictTranslator({ category: entries }).toValue("category", "VIP");
  expect(translate([first])).toEqual({ ok: true, value: "preferred" });
  expect(translate([first, second])).toMatchObject({ ok: false });
  expect(translate([first, second, { value: "VIP", label: "Other" }])).toEqual({
    ok: true,
    value: "VIP",
  });
});
