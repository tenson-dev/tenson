import { PassThrough } from "node:stream";

import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

import {
  createExcelDictTranslator,
  type ExcelColumnDef,
  maskPhoneCell,
  streamExcelWorkbookToWritable,
} from "./index";

async function collectStreamToBuffer(
  writeFn: (stream: PassThrough) => Promise<unknown>,
): Promise<Buffer> {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer | Uint8Array) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  await writeFn(stream);
  return Buffer.concat(chunks);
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
    expect(sheet?.getRow(3).getCell(5).value).toBe("2026-12-07 10:30:00");

    // Row 4: Bob (formula neutralized + empty phone + disabled status)
    expect(sheet?.getRow(4).getCell(2).value).toBe('\'=HYPERLINK("http://evil.example")');
    expect(sheet?.getRow(4).getCell(3).value ?? "").toBe("");
    expect(sheet?.getRow(4).getCell(4).value).toBe("停用");
  });
});
