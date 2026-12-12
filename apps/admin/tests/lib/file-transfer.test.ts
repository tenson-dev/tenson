import { FILE_BIZ_TYPES, FILE_STATUSES } from "@workspace/shared";
import messages from "@workspace/shared/i18n/messages/zh-CN";
import { createTranslator } from "use-intl/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import zh from "@/i18n/messages/zh-CN";
import {
  executeBinaryDownload,
  executeControlledDownload,
  executeControlledUploadBatch,
  openControlledDownloadUrl,
} from "@/lib/file-transfer";
import { INVALIDATE_SCOPES } from "@/lib/query-keys";

import { bindTestRegionalPreferences } from "../support/regional-preferences";

const { networkError } = zh.shell;
const { popupBlocked } = zh.transfer;
const translateValidation = createTranslator({ locale: "zh-CN", messages });

beforeEach(() => bindTestRegionalPreferences());

describe("file-transfer unified client seam", () => {
  it("executes 200 binary download with RFC 5987 filename parsing", async () => {
    const triggerBlobDownload = vi.fn();
    const notifySuccess = vi.fn();
    const notifyError = vi.fn();

    const outcome = await executeBinaryDownload(
      {
        url: "/api/users/export",
        query: { keyword: "alice", deptId: 2, status: undefined },
        fallbackFileName: "用户列表.xlsx",
        errorPrefix: "导出用户失败",
        supportAsyncExport: true,
      },
      {
        fetch: vi.fn(async (url) => {
          expect(url).toBe("/api/users/export?keyword=alice&deptId=2");
          return new Response(new Blob(["xlsx-bytes"]), {
            status: 200,
            headers: {
              "content-disposition":
                "attachment; filename=\"export.xlsx\"; filename*=UTF-8''%E7%94%A8%E6%88%B7%E5%88%97%E8%A1%A8_2026.xlsx",
            },
          });
        }) as unknown as typeof fetch,
        triggerBlobDownload,
        notifySuccess,
        notifyError,
      },
    );

    expect(outcome).toEqual({ kind: "downloaded", fileName: "用户列表_2026.xlsx" });
    expect(triggerBlobDownload).toHaveBeenCalledTimes(1);
    expect(notifySuccess).toHaveBeenCalledWith("已开始下载「用户列表_2026.xlsx」");
    expect(notifyError).not.toHaveBeenCalled();
  });

  it("handles 202 async Export Job handoff and invalidates exports cache", async () => {
    const invalidateQueryKeys = vi.fn(async () => {});
    const notifyInfo = vi.fn();

    const outcome = await executeBinaryDownload(
      {
        url: "/api/users/export",
        fallbackFileName: "用户列表.xlsx",
        errorPrefix: "导出用户失败",
        supportAsyncExport: true,
      },
      {
        fetch: vi.fn(
          async () =>
            new Response(
              JSON.stringify({ mode: "async", job: { totalRows: 12000, fileName: "u.xlsx" } }),
              {
                status: 202,
                headers: { "content-type": "application/json" },
              },
            ),
        ) as unknown as typeof fetch,
        invalidateQueryKeys,
        notifyInfo,
      },
    );

    expect(outcome).toEqual({ kind: "async", totalRows: 12000, fileName: "u.xlsx" });
    expect(invalidateQueryKeys).toHaveBeenCalledWith(INVALIDATE_SCOPES.exports);
    expect(notifyInfo).toHaveBeenCalledWith(expect.stringContaining("12,000"));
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
        fetch: vi.fn(async () => {
          throw new TypeError("Failed to fetch");
        }) as unknown as typeof fetch,
        notifyError,
      },
    );

    expect(outcome).toEqual({ kind: "failed", message: networkError });
    expect(notifyError).toHaveBeenCalledWith(networkError);
  });

  it("detects browser popup blockers on controlled download URLs", async () => {
    const notifyError = vi.fn();
    const opened = openControlledDownloadUrl("https://storage.local/signed", popupBlocked, {
      openWindow: () => null,
      notifyError,
    });
    expect(opened).toBe(false);
    expect(notifyError).toHaveBeenCalledWith(popupBlocked);

    const ok = await executeControlledDownload(
      async () => ({ data: { downloadUrl: "https://storage.local/signed" } }),
      {},
      {
        openWindow: () => ({}) as Window,
        notifyError,
      },
    );
    expect(ok).toBe(true);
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
