// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiPaths } from "@workspace/api-client";
import { XLSX_MIME_TYPE } from "@workspace/shared";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { UserImportDialog } from "@/components/system/user-import-dialog";
import zh from "@/i18n/messages/zh-CN";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

vi.mock("@/lib/api", async () => {
  const { createExcelTestClient } = await import("../../support/excel-client");
  return { apiFetchClient: createExcelTestClient((request) => globalThis.fetch(request)) };
});

type Failure =
  ApiPaths["/api/users/import"]["post"]["responses"][422]["content"]["application/json"];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return bindTestRegionalPreferences();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  { scenario: "ready", id: 42, failed: false },
  { scenario: "unconfigured", id: null, failed: false },
  { scenario: "upload failed", id: null, failed: true },
])(
  "keeps row errors in the User import dialog when the report is $scenario",
  async ({ id, failed }) => {
    const result: Failure = {
      code: "IMPORT_VALIDATION_FAILED",
      message: "未写入任何数据",
      totalRows: 201,
      failedRowCount: 201,
      importedCount: 0,
      errorCount: 201,
      errorsTruncated: true,
      errors: Array.from({ length: 200 }, (_, index) => ({
        rowNumber: index + 3,
        field: "phone",
        fieldLabel: "手机号",
        value: "******",
        message: "手机号格式错误",
      })),
      errorReportFileId: id,
      errorReportFileName: id ? "用户导入错误报告.xlsx" : null,
      errorReportUploadFailed: failed,
    };
    vi.stubGlobal("fetch", async () => Response.json(result, { status: 422 }));
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={new QueryClient()}>
            <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
              <UserImportDialog onOpenChange={() => {}} open />
            </IntlProvider>
          </QueryClientProvider>,
        ),
      );
      const dialog = document.querySelector('[role="dialog"]')!;
      const file = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
      const upload = new DataTransfer();
      upload.items.add(new File(["workbook"], "users.xlsx", { type: XLSX_MIME_TYPE }));
      await act(async () => {
        file.files = upload.files;
        file.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await act(async () =>
        dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
      );
      const text = dialog.textContent!;
      expect(text).toContain("201 行出错（201 处错误）");
      expect(text).toContain("第 3 行手机号******手机号格式错误");
      expect(text).toContain("仅展示前 200 条错误");
      expect(text.includes("下载错误报告")).toBe(id !== null);
      expect(text.includes("错误报告暂不可用")).toBe(failed);
    } finally {
      await act(async () => root.unmount());
    }
  },
);
