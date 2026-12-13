import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FILE_BIZ_TYPES, FILE_STATUSES, PERMISSIONS } from "@workspace/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { createTranslator } from "use-intl/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ControlledFileUploader,
  type DirectUploadTransport,
  uploadControlledFile,
} from "@/components/controlled-file-uploader";
import messages from "@/i18n/messages/zh-CN";
import { AuthzProvider } from "@/lib/authz";

import { bindTestRegionalPreferences } from "../support/regional-preferences";

const translateValidation = createTranslator({ locale: "zh-CN", messages });

beforeEach(() => bindTestRegionalPreferences());

describe("ControlledFileUploader and three-step presigned upload orchestration", () => {
  it.each([
    [FILE_BIZ_TYPES.GENERAL_ATTACHMENT, true],
    [FILE_BIZ_TYPES.STANDALONE, true],
    [FILE_BIZ_TYPES.USER_AVATAR, false],
  ] as const)("offers the allowed formats for %s", (bizType, acceptsPresentation) => {
    const queryClient = new QueryClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <AuthzProvider
          initialAuthz={{
            userId: "u1",
            deptId: 1,
            deptPath: "1",
            deptName: "总公司",
            isSuperAdmin: false,
            roleCodes: ["staff"],
            permissions: [PERMISSIONS.SYSTEM_FILE_UPLOAD, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
            dataScopes: [],
          }}
        >
          <IntlProvider locale="zh-CN" messages={messages} timeZone="Asia/Shanghai">
            <ControlledFileUploader bizType={bizType} />
          </IntlProvider>
        </AuthzProvider>
      </QueryClientProvider>,
    );

    expect(html).toContain("拖放文件至此处");
    expect(html).toContain("选择文件");
    const accepted = /accept="([^"]+)"/.exec(html)?.[1]?.split(",");
    expect(accepted).toContain(".png");
    expect(accepted?.includes(".pptx")).toBe(acceptsPresentation);
  });

  it.each([
    [FILE_BIZ_TYPES.GENERAL_ATTACHMENT, "script.sh", "application/x-sh"],
    [FILE_BIZ_TYPES.USER_AVATAR, "slides.ppt", "application/vnd.ms-powerpoint"],
  ] as const)(
    "rejects disallowed MIME types for %s before presign",
    async (bizType, name, type) => {
      const postSpy = vi.fn();
      const putSpy = vi.fn();
      const badFile = new File(["data"], name, { type });

      await expect(
        uploadControlledFile({
          translateValidation,
          bizType,
          file: badFile,
          api: { POST: postSpy } as never,
          transport: { putObject: putSpy },
        }),
      ).rejects.toThrow("不支持的文件 MIME 类型");

      expect(postSpy).not.toHaveBeenCalled();
      expect(putSpy).not.toHaveBeenCalled();
    },
  );

  it("executes presign -> direct PUT -> confirm in strict sequence", async () => {
    const file = new File(["hello world"], "readme.txt", { type: "text/plain" });
    const callOrder: string[] = [];

    const mockApi = {
      POST: vi.fn(async (path: string) => {
        callOrder.push(`api:${path}`);
        if (path === "/api/files/presign-upload") {
          return {
            data: {
              fileId: 42,
              uploadUrl: "http://localhost:9000/bucket/key?sig=1",
              method: "PUT",
              headers: { "Content-Type": "text/plain" },
              expiresInSeconds: 300,
              expiresAt: "2026-12-07T18:15:00.000Z",
            },
          };
        }
        return {
          data: {
            id: 42,
            originalName: "readme.txt",
            mimeType: "text/plain",
            sizeBytes: file.size,
            bizType: FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
            status: FILE_STATUSES.READY,
            deptId: 1,
            createdBy: "u1",
            expiresAt: null,
            createdAt: "2026-12-07T18:10:00.000Z",
          },
        };
      }),
    };

    const transport: DirectUploadTransport = {
      putObject: vi.fn(async ({ url, headers }) => {
        callOrder.push(`put:${url}`);
        expect(headers["Content-Type"]).toBe("text/plain");
      }),
    };

    const confirmed = await uploadControlledFile({
      translateValidation,
      file,
      api: mockApi as never,
      transport,
    });

    expect(confirmed.id).toBe(42);
    expect(confirmed.status).toBe(FILE_STATUSES.READY);
    expect(callOrder).toEqual([
      "api:/api/files/presign-upload",
      "put:http://localhost:9000/bucket/key?sig=1",
      "api:/api/files/{id}/confirm",
    ]);
  });

  it("reports the field details rejected by the upload-link endpoint", async () => {
    const transport: DirectUploadTransport = { putObject: vi.fn() };
    const api = {
      POST: vi.fn(async () => ({
        error: {
          message: "Request validation failed",
          details: [{ message: "文件名格式不正确" }, { message: "文件类别不可用" }],
        },
      })),
    };
    await expect(
      uploadControlledFile({
        file: new File(["hello"], "note.txt", { type: "text/plain" }),
        translateValidation,
        api: api as never,
        transport,
      }),
    ).rejects.toThrow("文件名格式不正确；文件类别不可用");
    expect(transport.putObject).not.toHaveBeenCalled();
  });

  it("aborts without calling confirm when direct S3 PUT fails", async () => {
    const file = new File(["hello"], "note.txt", { type: "text/plain" });
    const mockApi = {
      POST: vi.fn(async () => ({
        data: {
          fileId: 7,
          uploadUrl: "http://localhost:9000/bucket/key",
          method: "PUT",
          headers: { "Content-Type": "text/plain" },
          expiresInSeconds: 300,
          expiresAt: "2026-12-07T18:15:00.000Z",
        },
      })),
    };
    const transport: DirectUploadTransport = {
      putObject: vi.fn(async () => {
        throw new Error("对象存储直传失败（HTTP 403）");
      }),
    };

    await expect(
      uploadControlledFile({
        translateValidation,
        file,
        api: mockApi as never,
        transport,
      }),
    ).rejects.toThrow("对象存储直传失败");

    expect(mockApi.POST).toHaveBeenCalledTimes(1);
  });
});
