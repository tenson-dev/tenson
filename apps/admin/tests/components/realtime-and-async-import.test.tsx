// @vitest-environment happy-dom
import { IMPORT_JOB_STATUSES, XLSX_MIME_TYPE } from "@tenson/shared";
import { describe, expect, it, vi } from "vitest";

import { createImportController } from "@/lib/excel/import-controller";
import { type ImportRealtimeEvent } from "@/lib/excel/import-realtime";

describe("Async ImportController progress and completion feedback", () => {
  it("tracks 202 Accepted async import progress via realtime events and resolves on completion", async () => {
    let listener: ((event: ImportRealtimeEvent) => void) | null = null;
    const states: Array<{ submitting: boolean; phase: string | null; processedRows: number }> = [];
    const invalidate = vi.fn(async () => undefined);
    const notifySuccess = vi.fn();
    const notifyError = vi.fn();

    const controller = createImportController({
      requestImport: async () => ({
        response: new Response(
          JSON.stringify({
            jobId: 77,
            module: "users",
            status: IMPORT_JOB_STATUSES.PENDING,
            fileName: "bulk.xlsx",
            policy: "error",
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        ),
      }),
      subscribeRealtime: (cb) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      invalidate,
      notifySuccess,
      notifyError,
      onStateChange: (next) => {
        states.push({
          submitting: next.submitting,
          phase: next.asyncJob?.phase ?? null,
          processedRows: next.asyncJob?.processedRows ?? 0,
        });
      },
    });

    const file = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "bulk.xlsx", {
      type: XLSX_MIME_TYPE,
    });
    controller.selectFiles([file]);

    const pendingSubmit = controller.submit((key) => key, "error");
    await vi.waitFor(() => expect(listener).not.toBeNull());
    expect(controller.canClose()).toBe(false);

    listener!({
      type: "progress",
      payload: {
        jobId: 77,
        module: "users",
        phase: "validating",
        processedRows: 200,
        totalRows: null,
        errorCount: 0,
        updatedAt: "2026-12-14T10:00:01.000Z",
      },
    });
    listener!({
      type: "progress",
      payload: {
        jobId: 77,
        module: "users",
        phase: "committing",
        processedRows: 400,
        totalRows: 500,
        errorCount: 0,
        updatedAt: "2026-12-14T10:00:02.000Z",
      },
    });
    listener!({
      type: "completed",
      payload: {
        jobId: 77,
        module: "users",
        status: "completed",
        fileName: "bulk.xlsx",
        totalRows: 500,
        importedCount: 500,
        createdCount: 500,
        updatedCount: 0,
        skippedCount: 0,
        failedRowCount: 0,
        errorCount: 0,
        errorReportFileId: null,
        errorReportFileName: null,
        errorReportUploadFailed: false,
        message: null,
        completedAt: "2026-12-14T10:00:03.000Z",
      },
    });

    const outcome = await pendingSubmit;
    expect(outcome).toMatchObject({
      kind: "succeeded",
      totalRows: 500,
      createdCount: 500,
      importedCount: 500,
    });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(notifySuccess).toHaveBeenCalledTimes(1);
    expect(notifyError).not.toHaveBeenCalled();
    expect(controller.canClose()).toBe(true);
    expect(states).toContainEqual({ submitting: true, phase: "validating", processedRows: 200 });
    expect(states).toContainEqual({ submitting: true, phase: "committing", processedRows: 400 });
  });

  it("loads inline errors and errorReportFileId when an async import finishes with validation_failed", async () => {
    let listener: ((event: ImportRealtimeEvent) => void) | null = null;
    const notifyError = vi.fn();

    const controller = createImportController({
      requestImport: async () => ({
        response: new Response(
          JSON.stringify({
            jobId: 88,
            module: "users",
            status: IMPORT_JOB_STATUSES.PENDING,
            fileName: "bad.xlsx",
            policy: "error",
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        ),
      }),
      requestJobStatus: async (jobId) => ({
        data: {
          jobId,
          module: "users",
          fileName: "bad.xlsx",
          policy: "error",
          status: IMPORT_JOB_STATUSES.VALIDATION_FAILED,
          phase: null,
          totalRows: 10,
          processedRows: 10,
          importedCount: 0,
          createdCount: 0,
          updatedCount: 0,
          skippedCount: 0,
          failedRowCount: 1,
          errorCount: 1,
          errors: [
            {
              rowNumber: 4,
              field: "username",
              fieldLabel: "用户名",
              value: "admin",
              message: "用户名已存在",
            },
          ],
          errorsTruncated: false,
          errorReportFileId: 501,
          errorReportFileName: "error-report.xlsx",
          errorReportUploadFailed: false,
          errorCode: "IMPORT_VALIDATION_FAILED",
          errorMessage: "共 10 行，1 行出错",
          createdAt: "2026-12-14T10:00:00.000Z",
          finishedAt: "2026-12-14T10:00:02.000Z",
        },
      }),
      subscribeRealtime: (cb) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      invalidate: async () => undefined,
      notifySuccess: () => undefined,
      notifyError,
    });

    const file = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "bad.xlsx", {
      type: XLSX_MIME_TYPE,
    });
    controller.selectFiles([file]);

    const pendingSubmit = controller.submit((key) => key, "error");
    await vi.waitFor(() => expect(listener).not.toBeNull());

    listener!({
      type: "completed",
      payload: {
        jobId: 88,
        module: "users",
        status: "validation_failed",
        fileName: "bad.xlsx",
        totalRows: 10,
        importedCount: 0,
        createdCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        failedRowCount: 1,
        errorCount: 1,
        errorReportFileId: 501,
        errorReportFileName: "error-report.xlsx",
        errorReportUploadFailed: false,
        message: "共 10 行，1 行出错",
        completedAt: "2026-12-14T10:00:02.000Z",
      },
    });

    const outcome = await pendingSubmit;
    expect(outcome).toMatchObject({
      kind: "validation_failed",
      failure: {
        errorReportFileId: 501,
        errorCount: 1,
        errors: [expect.objectContaining({ rowNumber: 4, field: "username" })],
      },
    });
    expect(notifyError).toHaveBeenCalledWith("共 10 行，1 行出错");
  });
});
