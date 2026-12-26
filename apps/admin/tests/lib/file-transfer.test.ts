import { FILE_BIZ_TYPES, FILE_STATUSES } from "@tenson/shared";
import messages from "@tenson/shared/i18n/messages/zh-CN";
import { createTranslator } from "use-intl/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  bindBrowserRegionalPreferences,
  getBrowserPresentation,
} from "@/i18n/browser-regional-preferences";
import zh from "@/i18n/messages/zh-CN";
import {
  confirmControlledUpload,
  executeBinaryDownload,
  executeControlledDownload,
  executeControlledUploadBatch,
} from "@/lib/api/file-transfer";
import { INVALIDATE_SCOPES } from "@/lib/api/query-keys";

import { createExcelTestClient } from "../support/excel-client";
import { bindTestRegionalPreferences } from "../support/regional-preferences";

const { networkError } = zh.shell;
const translateValidation = createTranslator({ locale: "zh-CN", messages });

beforeEach(() => bindTestRegionalPreferences());

describe("file-transfer unified client seam", () => {
  it("executes 200 binary download with RFC 5987 filename parsing", async () => {
    const triggerBlobDownload = vi.fn();
    const notifySuccess = vi.fn();
    const notifyError = vi.fn();

    const presentation = getBrowserPresentation();
    const unbind = bindBrowserRegionalPreferences({
      getHeaders: () => ({ "accept-language": "zh-CN", "x-timezone": "Asia/Shanghai" }),
      getPresentation: () => presentation,
    });
    const outcome = await executeBinaryDownload(
      {
        url: "/api/users/export",
        exportBody: {
          filters: { keyword: "alice", deptId: 2, status: undefined },
          rows: { kind: "filtered" },
          columns: { kind: "standard" },
        },
        fallbackFileName: "用户列表.xlsx",
        errorPrefix: "导出用户失败",
      },
      {
        api: createExcelTestClient(async (request) => {
          expect(request.url).toBe("https://admin.local/api/users/export");
          expect(request.method).toBe("POST");
          expect(request.credentials).toBe("include");
          const { headers } = request;
          expect(headers.get("content-type")).toBe("application/json");
          expect(headers.has("idempotency-key")).toBe(false);
          expect(headers.get("accept-language")).toBe("zh-CN");
          expect(headers.get("x-timezone")).toBe("Asia/Shanghai");
          expect(await request.json()).toEqual({
            filters: { keyword: "alice", deptId: 2 },
            rows: { kind: "filtered" },
            columns: { kind: "standard" },
          });
          return new Response(new Blob(["xlsx-bytes"]), {
            status: 200,
            headers: {
              "content-disposition":
                "attachment; filename=\"export.xlsx\"; filename*=UTF-8''%E7%94%A8%E6%88%B7%E5%88%97%E8%A1%A8_2026.xlsx",
            },
          });
        }),
        triggerBlobDownload,
        notifySuccess,
        notifyError,
      },
    );

    unbind();
    expect(outcome).toEqual({ kind: "downloaded", fileName: "用户列表_2026.xlsx" });
    expect(triggerBlobDownload).toHaveBeenCalledTimes(1);
    expect(notifySuccess).toHaveBeenCalledWith("已开始下载「用户列表_2026.xlsx」");
    expect(notifyError).not.toHaveBeenCalled();
  });

  it("keeps the 202 Export Job acceptance result even when refreshing the export list fails", async () => {
    const invalidateQueryKeys = vi.fn(async () => {
      throw new Error("Refresh failed");
    });
    const notifyInfo = vi.fn();

    const outcome = await executeBinaryDownload(
      {
        url: "/api/users/export",
        fallbackFileName: "用户列表.xlsx",
        errorPrefix: "导出用户失败",
        exportBody: { filters: {}, rows: { kind: "filtered" }, columns: { kind: "standard" } },
      },
      {
        api: createExcelTestClient(
          async () =>
            new Response(
              JSON.stringify({ mode: "async", job: { totalRows: 12000, fileName: "u.xlsx" } }),
              {
                status: 202,
                headers: { "content-type": "application/json" },
              },
            ),
        ),
        invalidateQueryKeys,
        notifyInfo,
      },
    );

    expect(outcome).toEqual({ kind: "async", totalRows: 12000, fileName: "u.xlsx" });
    expect(invalidateQueryKeys).toHaveBeenCalledWith(INVALIDATE_SCOPES.exports);
    expect(notifyInfo).toHaveBeenCalledWith(expect.stringContaining("12,000"));
  });

  it.each([
    [
      400,
      "VALIDATION_ERROR",
      "errors.exportQuotaExceeded",
      "本次导出行数超出系统设定的单次导出上限，请缩小筛选范围后重试。",
    ],
    [400, "VALIDATION_ERROR", "errors.invalidInput", "请检查导出条件后重试"],
    [
      400,
      "VALIDATION_ERROR",
      "errors.exportSelectionLimit",
      "一次最多导出 5,000 条已选记录，请减少勾选数量。",
    ],
    [409, "CONFLICT", "errors.exportSelectionChanged", "已选记录发生变化，请重新选择后导出。"],
    [403, "FORBIDDEN", "errors.forbidden", "没有导出权限"],
  ] as const)(
    "handles export error %d without parsing translated text",
    async (status, code, messageKey, message) => {
      const notifyError = vi.fn();
      const outcome = await executeBinaryDownload(
        {
          url: "/api/users/export",
          exportBody: { filters: {}, rows: { kind: "filtered" }, columns: { kind: "standard" } },
          fallbackFileName: "用户列表.xlsx",
          errorPrefix: "导出用户失败",
        },
        {
          api: createExcelTestClient(async () =>
            Response.json({ code, messageKey, message: "Different server language" }, { status }),
          ),
          notifyError,
        },
      );
      expect(outcome).toEqual({ kind: "failed", message });
      expect(notifyError).toHaveBeenCalledWith(message);
    },
  );

  it("lets the User retry confirmation without another PUT after a storage denial", async () => {
    const api = createExcelTestClient(async () =>
      Response.json(
        {
          code: "VALIDATION_ERROR",
          messageKey: "errors.storageQuotaExceeded",
          message: "Storage exhausted",
        },
        { status: 400 },
      ),
    );
    await expect(confirmControlledUpload(91, api)).rejects.toMatchObject({
      fileId: 91,
      message: "受控文件存储空间已达上限，请清理冗余文件或调整存储容量上限后重试。",
    });
  });

  it("shows the specific validation details when export input is invalid", async () => {
    const outcome = await executeBinaryDownload(
      {
        url: "/api/users/export",
        exportBody: {
          filters: {},
          rows: { kind: "selected", ids: ["a", "a"] },
          columns: { kind: "standard" },
        },
        fallbackFileName: "用户列表.xlsx",
        errorPrefix: "导出用户失败",
      },
      {
        api: createExcelTestClient(async () =>
          Response.json(
            {
              code: "VALIDATION_ERROR",
              messageKey: "errors.invalidInput",
              message: "Invalid input",
              details: [
                { path: ["rows", "ids"], message: "已选记录不能重复" },
                { path: ["filters"], message: "日期范围无效" },
              ],
            },
            { status: 400 },
          ),
        ),
        notifyError: vi.fn(),
      },
    );
    expect(outcome).toEqual({ kind: "failed", message: "已选记录不能重复；日期范围无效" });
  });

  it("surfaces localized network error when binary download fetch throws TypeError", async () => {
    const notifyError = vi.fn();
    const outcome = await executeBinaryDownload(
      {
        url: "/api/users/import/template",
        fallbackFileName: "用户导入模板.xlsx",
        errorPrefix: "下载导入模板失败",
      },
      {
        api: createExcelTestClient(async (request) => {
          expect(request.method).toBe("GET");
          expect(request.body).toBeNull();
          throw new TypeError("Failed to fetch");
        }),
        notifyError,
      },
    );

    expect(outcome).toEqual({ kind: "failed", message: networkError });
    expect(notifyError).toHaveBeenCalledWith(networkError);
  });

  it("reports revoked access when a controlled download is denied", async () => {
    const notifyError = vi.fn();
    const ok = await executeControlledDownload(
      async () => ({ error: { code: "FORBIDDEN", message: "无权下载此文件" } }),
      {},
      { notifyError },
    );
    expect(ok).toBe(false);
    expect(notifyError).toHaveBeenCalledExactlyOnceWith("无权下载此文件");
  });

  it("surfaces field details from a failed controlled download", async () => {
    const notifyError = vi.fn();
    const opened = await executeControlledDownload(
      async () => ({
        error: {
          message: "Request validation failed",
          details: [
            { path: ["fileId"], message: "文件 ID 必须为正整数" },
            { path: ["bizType"], message: "请选择文件类别" },
            { path: ["name"], messageKey: "validation.nameRequired" },
            { path: ["username"], message: "validation.usernameRequired" },
          ],
        },
      }),
      {},
      { notifyError },
    );

    expect(opened).toBe(false);
    expect(notifyError).toHaveBeenCalledWith(
      "文件 ID 必须为正整数；请选择文件类别；姓名不能为空；请输入用户名",
    );
  });

  it("retains failed files in remaining during controlled upload batch", async () => {
    const goodFile = new File(["ok"], "ok.txt", { type: "text/plain" });
    const badFile = new File(["#!/bin/sh"], "bad.sh", { type: "application/x-sh" });
    const uploadedItems: number[] = [];
    const notifySuccess = vi.fn();
    const notifyError = vi.fn();

    const mockApi = {
      POST: vi.fn(async (path: string) => {
        if (path === "/api/files/presign-upload") {
          return {
            data: {
              fileId: 7,
              uploadUrl: "http://localhost:9000/put",
              method: "PUT",
              headers: { "Content-Type": "text/plain" },
              expiresInSeconds: 300,
              expiresAt: "2026-12-07T19:00:00.000Z",
            },
          };
        }
        return {
          data: {
            id: 7,
            originalName: "ok.txt",
            mimeType: "text/plain",
            sizeBytes: 2,
            bizType: FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
            status: FILE_STATUSES.READY,
            deptId: 1,
            createdBy: "u1",
            expiresAt: null,
            createdAt: "2026-12-07T18:55:00.000Z",
          },
        };
      }),
    };

    const result = await executeControlledUploadBatch([goodFile, badFile], {
      translateValidation,
      api: mockApi as never,
      transport: { putObject: vi.fn(async () => {}) },
      onFileUploaded: (item) => uploadedItems.push(item.id),
      notifySuccess,
      notifyError,
    });

    expect(result.uploaded).toHaveLength(1);
    expect(uploadedItems).toEqual([7]);
    expect(result.remaining).toEqual([badFile]);
    expect(result.lastError).toContain("不支持的文件 MIME 类型");
    expect(notifySuccess).toHaveBeenCalledTimes(1);
    expect(notifyError).toHaveBeenCalledTimes(1);
  });
});
