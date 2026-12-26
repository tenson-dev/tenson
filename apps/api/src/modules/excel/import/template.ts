import { DEFAULT_LOCALE, type Locale } from "@tenson/shared/i18n";
import ExcelJS from "exceljs";

import { createApiTranslator } from "../../../lib/http/i18n";
import { createExcelDictTranslator, type ExcelDictTranslator } from "../dict-translator";
import type { ExcelImportColumnSpec } from "./options";

const HEADER_FILL: ExcelJS.Fill = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFF3F4F6" },
};

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFD1D5DB" } },
  left: { style: "thin", color: { argb: "FFD1D5DB" } },
  bottom: { style: "thin", color: { argb: "FFD1D5DB" } },
  right: { style: "thin", color: { argb: "FFD1D5DB" } },
};

// Every non-empty data row is imported. Keep examples exclusively on the instructions sheet.
export async function buildExcelImportTemplateBuffer(options: {
  readonly dataSheetName: string;
  readonly columns: readonly ExcelImportColumnSpec[];
  readonly dictTranslator?: ExcelDictTranslator;
  readonly extraNotes?: readonly { readonly title: string; readonly detail: string }[];
  readonly locale?: Locale;
}): Promise<Buffer> {
  const locale = options.locale ?? DEFAULT_LOCALE;
  const t = createApiTranslator(locale);
  const dictTranslator = options.dictTranslator ?? createExcelDictTranslator({});
  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date();

  const dataSheet = workbook.addWorksheet(options.dataSheetName, {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  dataSheet.columns = options.columns.map((col) => ({
    header: col.header,
    key: col.key,
    width: col.width ?? 20,
    style: col.textFormat ? { numFmt: "@" } : undefined,
  }));

  const headerRow = dataSheet.getRow(1);
  headerRow.height = 24;
  headerRow.eachCell((cell, colNumber) => {
    const colSpec = options.columns[colNumber - 1];
    cell.font = {
      bold: true,
      size: 11,
      color: colSpec?.required ? { argb: "FFB91C1C" } : { argb: "FF111827" },
    };
    cell.fill = HEADER_FILL;
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = THIN_BORDER;
  });

  const guideSheet = workbook.addWorksheet(t("excel.instructionsSheet"), {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  guideSheet.columns = [
    { header: t("excel.column"), key: "header", width: 18 },
    { header: t("excel.required"), key: "required", width: 12 },
    { header: t("excel.description"), key: "description", width: 42 },
    { header: t("excel.allowedValues"), key: "allowedValues", width: 34 },
    { header: t("excel.example"), key: "example", width: 24 },
  ];

  const guideHeader = guideSheet.getRow(1);
  guideHeader.height = 24;
  guideHeader.eachCell((cell) => {
    cell.font = { bold: true, size: 11 };
    cell.fill = HEADER_FILL;
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = THIN_BORDER;
  });

  for (const col of options.columns) {
    const acceptedValues = col.dictCode ? dictTranslator.getTemplateValues(col.dictCode) : [];
    const hintParts: string[] = [];
    if (acceptedValues.length > 0) {
      hintParts.push(t("excel.valuesHint", { values: acceptedValues.join(" · ") }));
    }
    if (col.extraHint) {
      hintParts.push(col.extraHint);
    }
    const row = guideSheet.addRow({
      header: col.header,
      required: t(col.required ? "excel.requiredValue" : "excel.optionalValue"),
      description: col.description,
      allowedValues: hintParts.join(locale === "en-US" ? "; " : "；") || "-",
      example: col.example,
    });
    row.eachCell((cell) => {
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: "middle", wrapText: true };
    });
  }

  if (options.extraNotes && options.extraNotes.length > 0) {
    guideSheet.addRow([]);
    for (const note of options.extraNotes) {
      const noteRow = guideSheet.addRow({
        header: note.title,
        required: "-",
        description: note.detail,
        allowedValues: "-",
        example: "-",
      });
      noteRow.eachCell((cell) => {
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: "middle", wrapText: true };
      });
    }
  }

  const rawBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(rawBuffer);
}
