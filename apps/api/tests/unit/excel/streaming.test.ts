import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";

import ExcelJS from "exceljs";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { reorderZipArchiveFileForStreaming } from "../../../src/modules/excel/import";
import {
  buildExcelImportTemplateBuffer,
  createExcelDictTranslator,
  type ExcelColumnDef,
  ExcelImportError,
  inspectZipArchiveSafety,
  maskPhoneCell,
  readExcelRowsStream,
  streamExcelWorkbookToWritable,
  validateXlsxUploadBuffer,
  XLSX_MIME_TYPE,
} from "../../../src/modules/excel/index";

describe("on-disk workbook reordering", () => {
  function archive() {
    const bytes = Buffer.from(zipSync({ a: Buffer.alloc(1024), b: Buffer.from("b") }));
    const first = bytes.readUInt32LE(bytes.length - 6);
    const second = first + 46 + 1;
    return { bytes, first, second };
  }

  async function reorder(
    bytes: Buffer,
    options?: Parameters<typeof reorderZipArchiveFileForStreaming>[2],
  ) {
    await using dir = await mkdtempDisposable(join(tmpdir(), "excel-reorder-"));
    const source = join(dir.path, "source");
    await writeFile(source, bytes);
    await reorderZipArchiveFileForStreaming(source, join(dir.path, "ordered"), options);
  }

  it.each(["duplicate", "overlap"])("rejects %s local ranges", async (kind) => {
    const { bytes, first, second } = archive();
    if (kind === "duplicate") bytes.writeUInt32LE(0, second + 42);
    else bytes.writeUInt32LE(bytes.readUInt32LE(first + 20) + 1, first + 20);
    await expect(reorder(bytes)).rejects.toMatchObject({ code: "MALFORMED_WORKBOOK" });
  });

  it("checks entry and byte budgets, including real expansion after rewriting", async () => {
    const { bytes, first } = archive();
    await expect(
      reorder(bytes, { maxZipEntries: 2, maxUncompressedBytes: 1025 }),
    ).resolves.toBeUndefined();
    await expect(reorder(bytes, { maxZipEntries: 1 })).rejects.toMatchObject({
      code: "ZIP_BOMB_LIMIT",
      messageKey: "errors.excelArchiveEntriesExceeded",
    });
    await expect(reorder(bytes, { maxUncompressedBytes: 100 })).rejects.toMatchObject({
      code: "ZIP_BOMB_LIMIT",
      messageKey: "errors.excelArchiveTooLarge",
    });
    bytes.writeUInt32LE(1, first + 24);
    await expect(reorder(bytes, { maxUncompressedBytes: 100 })).rejects.toMatchObject({
      code: "ZIP_BOMB_LIMIT",
      messageKey: "errors.excelExpandedSizeExceeded",
    });
    bytes.writeUInt32LE(bytes.length + 1, first + 20);
    await expect(reorder(bytes)).rejects.toMatchObject({
      messageKey: "errors.excelArchiveTooLarge",
    });
  });

  it("propagates cancellation before reordering", async () => {
    const signal = AbortSignal.abort();
    await expect(reorder(archive().bytes, { signal })).rejects.toBe(signal.reason);
  });
});

async function collectStreamToBuffer(
  writeFn: (stream: PassThrough) => Promise<unknown>,
): Promise<Buffer> {
  const stream = new PassThrough();
  const [workbook] = await Promise.all([buffer(stream), writeFn(stream)]);
  return workbook;
}

describe("declarative ExcelJS streaming engine and bidirectional Dictionary translator", () => {
  it("translates Dictionary codes to labels and reverses labels back to codes with allowedLabels on errors", () => {
    const translator = createExcelDictTranslator({
      sys_user_status: [
        { value: "active", label: "正常" },
        { value: "disabled", label: "停用" },
      ],
    });

    expect(translator.toLabel("sys_user_status", "active")).toBe("正常");
    expect(translator.toLabel("sys_user_status", "disabled")).toBe("停用");
    expect(translator.toLabel("sys_user_status", "unknown")).toBe("unknown");
    expect(translator.toLabel("sys_user_status", null)).toBe("");

    expect(translator.toValue("sys_user_status", "正常")).toEqual({ ok: true, value: "active" });
    expect(translator.toValue("sys_user_status", "disabled")).toEqual({
      ok: true,
      value: "disabled",
    });
    expect(translator.toValue("sys_user_status", "已注销")).toEqual({
      ok: false,
      allowedLabels: ["正常", "停用"],
    });
  });

  it.each([
    ["zh-CN", "是", "否"],
    ["en-US", "Yes", "No"],
    ["ja-JP", "はい", "いいえ"],
  ] as const)("writes boolean values in %s", async (locale, yes, no) => {
    const buffer = await collectStreamToBuffer((stream) =>
      streamExcelWorkbookToWritable({
        sheetName: "Results",
        columns: [{ key: "result", header: "Result", value: (value: boolean) => value }],
        batches: [[true, false]],
        stream,
        preferences: { locale, timezone: "UTC" },
      }),
    );
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    expect(workbook.worksheets[0]?.getCell("A2").value).toBe(yes);
    expect(workbook.worksheets[0]?.getCell("A3").value).toBe(no);
  });

  it("streams multi-level headers, Dictionary labels, masked phones, and formula neutralization into valid xlsx", async () => {
    interface SampleUserRow {
      username: string;
      name: string;
      phone: string | null;
      status: string;
      createdAt: Date;
    }

    const columns: readonly ExcelColumnDef<SampleUserRow>[] = [
      { key: "username", header: "用户名", groupHeader: "基础信息", value: (r) => r.username },
      { key: "name", header: "姓名", groupHeader: "基础信息", value: (r) => r.name },
      {
        key: "phone",
        header: "手机号",
        groupHeader: "联系方式",
        mask: maskPhoneCell,
        value: (r) => r.phone,
      },
      {
        key: "status",
        header: "状态",
        dictCode: "sys_user_status",
        value: (r) => r.status,
      },
      { key: "createdAt", header: "创建时间", value: (r) => r.createdAt },
    ];

    const translator = createExcelDictTranslator({
      sys_user_status: [
        { value: "active", label: "正常" },
        { value: "disabled", label: "停用" },
      ],
    });

    async function* generateBatches(): AsyncGenerator<readonly SampleUserRow[]> {
      yield [
        {
          username: "alice",
          name: "爱丽丝",
          phone: "13812345678",
          status: "active",
          createdAt: new Date("2026-12-07T02:30:00.000Z"),
        },
      ];
      yield [
        {
          username: "bob",
          name: '=HYPERLINK("http://evil.example")',
          phone: null,
          status: "disabled",
          createdAt: new Date("2026-12-07T03:00:00.000Z"),
        },
      ];
    }

    const buffer = await collectStreamToBuffer((stream) =>
      streamExcelWorkbookToWritable({
        sheetName: "用户导出",
        columns,
        batches: generateBatches(),
        dictTranslator: translator,
        stream,
      }),
    );

    const parsed = new ExcelJS.Workbook();
    await parsed.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = parsed.getWorksheet("用户导出");
    expect(sheet).toBeDefined();

    // Row 1: group headers, Row 2: sub headers, Row 3 & 4: data rows
    expect(sheet?.rowCount).toBe(4);
    expect(sheet?.getRow(1).getCell(1).value).toBe("基础信息");
    expect(sheet?.getRow(2).getCell(1).value).toBe("用户名");
    expect(sheet?.getRow(2).getCell(2).value).toBe("姓名");
    expect(sheet?.getRow(1).getCell(4).value).toBe("状态");

    // Row 3: Alice
    expect(sheet?.getRow(3).getCell(1).value).toBe("alice");
    expect(sheet?.getRow(3).getCell(2).value).toBe("爱丽丝");
    expect(sheet?.getRow(3).getCell(3).value).toBe("138****5678");
    expect(sheet?.getRow(3).getCell(4).value).toBe("正常");
    expect(sheet?.getRow(3).getCell(5).value).toBe("2026/12/07 10:30:00");

    // Row 4: Bob (formula neutralized + empty phone + disabled status)
    expect(sheet?.getRow(4).getCell(2).value).toBe('\'=HYPERLINK("http://evil.example")');
    expect(sheet?.getRow(4).getCell(3).value ?? "").toBe("");
    expect(sheet?.getRow(4).getCell(4).value).toBe("停用");
  });

  it("neutralizes OWASP formula injection prefixes (=, +, -, @, tab, CR, leading whitespace) while preserving numbers", async () => {
    interface FormulaRow {
      text: string;
      amount: number;
    }

    const cases: ReadonlyArray<{ input: string; expected: string }> = [
      { input: "=CMD|' /C calc'!A0", expected: "'=CMD|' /C calc'!A0" },
      { input: "+1+1", expected: "'+1+1" },
      { input: "-2+3", expected: "'-2+3" },
      { input: "@SUM(1,2)", expected: "'@SUM(1,2)" },
      { input: "\tplain", expected: "'\tplain" },
      // XML 1.0 normalizes bare CR (\r) to LF (\n) when parsing .xlsx back
      { input: "\rplain", expected: "'\nplain" },
      { input: "  =HYPERLINK()", expected: "'  =HYPERLINK()" },
      { input: "safe text", expected: "safe text" },
    ];

    async function* batches(): AsyncGenerator<readonly FormulaRow[]> {
      yield cases.map(({ input }, index) => ({ text: input, amount: index - 2 }));
    }

    const buffer = await collectStreamToBuffer((stream) =>
      streamExcelWorkbookToWritable({
        sheetName: "安全校验",
        columns: [
          { key: "text", header: "文本", value: (r) => r.text },
          { key: "amount", header: "数值", value: (r) => r.amount },
        ],
        batches: batches(),
        stream,
      }),
    );

    const parsed = new ExcelJS.Workbook();
    await parsed.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = parsed.getWorksheet("安全校验");
    expect(sheet?.rowCount).toBe(cases.length + 1);

    for (let i = 0; i < cases.length; i++) {
      expect(sheet?.getRow(i + 2).getCell(1).value).toBe(cases[i]?.expected);
    }
    expect(sheet?.getRow(2).getCell(2).value).toBe(-2);
  });

  it("generates two-sheet import templates with Dictionary hints and streams rows back with Zip Bomb / row-limit guards", async () => {
    const translator = createExcelDictTranslator({
      sys_user_status: [
        { value: "active", label: "正常" },
        { value: "disabled", label: "停用" },
      ],
    });

    const templateBuf = await buildExcelImportTemplateBuffer({
      dataSheetName: "用户导入数据",
      columns: [
        {
          key: "username",
          header: "用户名",
          required: true,
          example: "alice",
          description: "登录名",
        },
        {
          key: "status",
          header: "状态",
          required: false,
          example: "正常",
          description: "用户状态",
          dictCode: "sys_user_status",
        },
      ],
      dictTranslator: translator,
    });

    validateXlsxUploadBuffer({
      fileName: "template.xlsx",
      mimeType: XLSX_MIME_TYPE,
      buffer: templateBuf,
    });

    await expect(
      readExcelRowsStream({
        buffer: templateBuf,
        requiredHeaders: ["用户名"],
      }),
    ).rejects.toMatchObject({ messageKey: "errors.excelNoData" });

    const filled = new ExcelJS.Workbook();
    await filled.xlsx.load(templateBuf as unknown as ArrayBuffer);
    filled.worksheets[0]!.addRow(["alice", "正常"]);
    const parsed = await readExcelRowsStream({
      buffer: Buffer.from(await filled.xlsx.writeBuffer()),
      requiredHeaders: ["用户名"],
    });
    expect(parsed.headers).toEqual(["用户名", "状态"]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toEqual({
      rowNumber: 2,
      cells: { 用户名: "alice", 状态: "正常" },
    });

    // Reject non-.xlsx, invalid magic bytes, and oversized files
    expect(() =>
      validateXlsxUploadBuffer({
        fileName: "users.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("a,b\n1,2"),
      }),
    ).toThrow(ExcelImportError);

    expect(() =>
      validateXlsxUploadBuffer({
        fileName: "fake.xlsx",
        mimeType: XLSX_MIME_TYPE,
        buffer: Buffer.from("not-a-zip-archive"),
      }),
    ).toThrow(ExcelImportError);

    // Enforce row limit during streaming read
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sheet1");
    ws.addRow(["用户名 *", "姓名（必填）"]);
    ws.addRow(["u1", "用户1"]);
    ws.addRow(["", ""]); // blank row skipped
    ws.addRow(["u2", "用户2"]);
    ws.addRow(["u3", "用户3"]);
    const multiRowBuf = Buffer.from(await wb.xlsx.writeBuffer());

    const okTwo = await readExcelRowsStream({
      buffer: multiRowBuf,
      requiredHeaders: ["用户名", "姓名"],
      maxRows: 3,
    });
    expect(okTwo.rows).toHaveLength(3);
    expect(okTwo.rows[1]?.rowNumber).toBe(4);

    await expect(
      readExcelRowsStream({
        buffer: multiRowBuf,
        requiredHeaders: ["用户名", "姓名"],
        maxRows: 2,
      }),
    ).rejects.toMatchObject({ code: "ROW_LIMIT_EXCEEDED" });

    // Enforce Zip Bomb / per-cell character ceiling
    const bombWb = new ExcelJS.Workbook();
    const bombWs = bombWb.addWorksheet("Sheet1");
    bombWs.addRow(["用户名"]);
    bombWs.addRow(["x".repeat(500)]);
    const bombBuf = Buffer.from(await bombWb.xlsx.writeBuffer());

    await expect(
      readExcelRowsStream({
        buffer: bombBuf,
        requiredHeaders: ["用户名"],
        maxCellChars: 100,
      }),
    ).rejects.toMatchObject({ code: "ZIP_BOMB_LIMIT" });

    // Enforce pre-decompression ZIP Central Directory uncompressed-bytes Zip Bomb ceiling
    await expect(
      readExcelRowsStream({
        buffer: bombBuf,
        requiredHeaders: ["用户名"],
        maxUncompressedBytes: 512,
      }),
    ).rejects.toMatchObject({ code: "ZIP_BOMB_LIMIT" });

    // Enforce streaming real decompressed bytes even if Central Directory declared sizes are forged to 1 byte
    const forgedBuf = Buffer.from(bombBuf);
    const eocdOffset = forgedBuf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    expect(eocdOffset).toBeGreaterThan(0);
    const cdOffset = forgedBuf.readUInt32LE(eocdOffset + 16);
    const cdSize = forgedBuf.readUInt32LE(eocdOffset + 12);
    let cursor = cdOffset;
    while (cursor + 46 <= cdOffset + cdSize) {
      forgedBuf.writeUInt32LE(1, cursor + 24);
      const nameLen = forgedBuf.readUInt16LE(cursor + 28);
      const extraLen = forgedBuf.readUInt16LE(cursor + 30);
      const commentLen = forgedBuf.readUInt16LE(cursor + 32);
      cursor += 46 + nameLen + extraLen + commentLen;
    }
    expect(() => inspectZipArchiveSafety(forgedBuf, { maxUncompressedBytes: 512 })).toThrow(
      ExcelImportError,
    );
  });
});
