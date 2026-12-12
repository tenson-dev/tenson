import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { createTranslator } from "use-intl/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UserImportDialog } from "@/components/system/user-import-dialog";
import zh from "@/i18n/messages/zh-CN";
import { createImportController, isValidImportFile, uploadWorkbook } from "@/lib/import-controller";

import { createExcelTestClient } from "../../support/excel-client";
import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const translateValidation = createTranslator({ locale: "zh-CN", messages: zh });

function makeXlsxFile(name = "users.xlsx") {
  return new File(["PK\x03\x04content"], name, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

function requestImport(fetch: (request: Request) => Promise<Response>) {
  const api = createExcelTestClient(fetch);
  return (file: File) =>
    uploadWorkbook({ path: "/api/users/import", file, conflictPolicy: "error" }, api);
}

beforeEach(() => bindTestRegionalPreferences());

describe("UserImportDialog and ImportController", () => {
  it("renders cleanly in SSR when closed", () => {
    const queryClient = new QueryClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
          <UserImportDialog onOpenChange={() => {}} open={false} />
        </IntlProvider>
      </QueryClientProvider>,
    );
    expect(html).toBe("");
  });

  it("validates .xlsx extension, non-empty content, and 10 MB size ceiling", () => {
    expect(isValidImportFile(makeXlsxFile())).toEqual({ ok: true });

    const wrongExt = new File(["a,b\n1,2"], "users.csv", { type: "text/csv" });
    expect(isValidImportFile(wrongExt).ok).toBe(false);

    const empty = new File([], "empty.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    expect(isValidImportFile(empty).ok).toBe(false);

    const oversized = {
      name: "huge.xlsx",
      size: 11 * 1024 * 1024,
    } as File;
    expect(isValidImportFile(oversized).ok).toBe(false);
  });

  it("preserves committed counts when refreshing Users fails and sends one direct multipart request without an idempotency key", async () => {
    const notifySuccess = vi.fn();
    const notifyError = vi.fn();
    const invalidate = vi.fn(async () => {
      throw new Error("List refresh failed");
    });
    const onCompleted = vi.fn();

    const counts = {
      totalRows: 5,
      importedCount: 5,
      createdCount: 5,
      updatedCount: 0,
      skippedCount: 0,
    };
    const uploads: Request[] = [];
    const controller = createImportController({
      requestImport: requestImport(async (request) => {
        uploads.push(request);
        return Response.json(counts);
      }),
      notifySuccess,
      notifyError,
      invalidate,
      onCompleted,
    });

    controller.selectFiles([makeXlsxFile()]);
    const outcome = await controller.submit(translateValidation);

    expect(outcome).toEqual({ kind: "succeeded", ...counts });
    expect(uploads).toHaveLength(1);
    const [upload] = uploads;
    expect(upload?.url).toBe("https://admin.local/api/users/import");
    expect(upload?.credentials).toBe("include");
    expect(upload?.method).toBe("POST");
    expect(upload?.headers.has("idempotency-key")).toBe(false);
    const form = await upload!.formData();
    expect(form.getAll("file")).toHaveLength(1);
    expect(form.get("conflictPolicy")).toBe("error");
    expect((form.get("file") as File).name).toBe("users.xlsx");
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(notifySuccess).toHaveBeenCalledWith("新增 5 条，更新 0 条，跳过 0 条。");
    expect(onCompleted).toHaveBeenCalledTimes(1);
    expect(controller.getState()).toEqual({
      files: [],
      submitting: false,
      failure: null,
      success: counts,
    });
    expect(notifyError).not.toHaveBeenCalled();
  });

  it("handles 422 validation failures with structured errors and error report fileId without closing", async () => {
    const notifyError = vi.fn();
    const invalidate = vi.fn(async () => {});
    const onCompleted = vi.fn();

    const controller = createImportController({
      requestImport: requestImport(
        async () =>
          new Response(
            JSON.stringify({
              code: "IMPORT_VALIDATION_FAILED",
              message: "共解析 3 行，其中 1 行存在校验错误，未写入任何数据",
              totalRows: 3,
              failedRowCount: 1,
              importedCount: 0,
              errorCount: 1,
              errors: [
                {
                  rowNumber: 2,
                  field: "email",
                  fieldLabel: "邮箱",
                  value: "bad",
                  message: "请输入合法的邮箱地址",
                },
              ],
              errorsTruncated: false,
              errorReportFileId: 99,
              errorReportFileName: "用户导入错误报告_2026.xlsx",
              errorReportUploadFailed: false,
            }),
            { status: 422, headers: { "content-type": "application/json" } },
          ),
      ),
      notifySuccess: vi.fn(),
      notifyError,
      invalidate,
      onCompleted,
    });

    controller.selectFiles([makeXlsxFile()]);
    const outcome = await controller.submit(translateValidation);

    expect(outcome.kind).toBe("validation_failed");
    expect(controller.getState().failure?.errorReportFileId).toBe(99);
    expect(controller.getState().failure?.errors).toHaveLength(1);
    expect(invalidate).not.toHaveBeenCalled();
    expect(onCompleted).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledWith(expect.stringContaining("1 行存在校验错误"));
  });

  it("guards against synchronous double-submit, locks closing while pending, and handles malformed JSON / network TypeError", async () => {
    let resolveFetch: ((res: Response) => void) | null = null;
    const fetchSpy = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const notifyError = vi.fn();

    const controller = createImportController({
      requestImport: requestImport(fetchSpy),
      notifySuccess: vi.fn(),
      notifyError,
      invalidate: vi.fn(async () => {}),
    });

    controller.selectFiles([makeXlsxFile()]);
    const first = controller.submit(translateValidation);
    const second = await controller.submit(translateValidation);

    expect(second).toEqual({ kind: "busy" });
    expect(controller.canClose()).toBe(false);
    expect(controller.reset()).toBe(false);
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

    // Resolve with malformed 422 JSON to confirm defensive JSON parsing
    resolveFetch!(new Response("<html>502 Bad Gateway</html>", { status: 422 }));
    const firstOutcome = await first;
    expect(firstOutcome.kind).toBe("error");
    expect(controller.canClose()).toBe(true);
    expect(notifyError).toHaveBeenCalledWith("无法读取校验结果，请重试。");

    // Verify network TypeError is localized
    const networkController = createImportController({
      requestImport: requestImport(async () => {
        throw new TypeError("Failed to fetch");
      }),
      notifySuccess: vi.fn(),
      notifyError,
      invalidate: vi.fn(async () => {}),
    });
    networkController.selectFiles([makeXlsxFile()]);
    const netOutcome = await networkController.submit(translateValidation);
    expect(netOutcome).toEqual({ kind: "error", message: zh.shell.networkError });
  });

  it("reports multipart HTTP validation details when the import cannot begin", async () => {
    const notifyError = vi.fn();
    const controller = createImportController({
      requestImport: requestImport(async () =>
        Response.json(
          {
            message: "Request validation failed",
            details: [
              { path: ["file"], message: "无法读取上传文件" },
              { path: ["department"], message: "所选部门不可用" },
            ],
          },
          { status: 400 },
        ),
      ),
      notifySuccess: vi.fn(),
      notifyError,
      invalidate: vi.fn(async () => {}),
    });
    controller.selectFiles([makeXlsxFile()]);
    await expect(controller.submit(translateValidation)).resolves.toEqual({
      kind: "error",
      message: "无法读取上传文件；所选部门不可用",
    });
    expect(notifyError).toHaveBeenCalledWith("无法读取上传文件；所选部门不可用");
  });

  it("suppresses post-resolution UI callbacks when unmounted mid-flight", async () => {
    let mounted = true;
    const { promise, resolve } = Promise.withResolvers<Response>();
    const onCompleted = vi.fn();
    const onStateChange = vi.fn();

    const controller = createImportController({
      requestImport: requestImport(() => promise),
      notifySuccess: vi.fn(),
      notifyError: vi.fn(),
      invalidate: vi.fn(async () => {}),
      onCompleted,
      onStateChange,
      isMounted: () => mounted,
    });

    controller.selectFiles([makeXlsxFile()]);
    const pending = controller.submit(translateValidation);
    const stateChangesBeforeUnmount = onStateChange.mock.calls.length;

    mounted = false;
    resolve(
      new Response(
        JSON.stringify({
          totalRows: 1,
          importedCount: 1,
          createdCount: 1,
          updatedCount: 0,
          skippedCount: 0,
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    await pending;

    expect(onCompleted).not.toHaveBeenCalled();
    expect(onStateChange).toHaveBeenCalledTimes(stateChangesBeforeUnmount);
  });
});
