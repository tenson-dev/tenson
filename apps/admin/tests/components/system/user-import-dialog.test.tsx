// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { XLSX_MIME_TYPE } from "@tenson/shared";
import { fireEvent, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, it, expect, vi } from "vitest";

import { UserImportDialog } from "@/components/system/user-import-dialog";
import zh from "@/i18n/messages/zh-CN";

import { captureDownloads } from "../../support/downloads";
import { bindTestRegionalPreferences } from "../../support/regional-preferences";
const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));

beforeEach(() => bindTestRegionalPreferences());

afterEach(cleanup);

function openImport() {
  server.use(api.get("/api/users/import/jobs", () => Response.json({ items: [], total: 0 })));
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
        <UserImportDialog open onOpenChange={onOpenChange} />
      </IntlProvider>
    </QueryClientProvider>,
  );
  return onOpenChange;
}

it("downloads the User template with the localized workbook name", async () => {
  server.use(
    api.get(
      "/api/users/import/template",
      () => new Response("template", { headers: { "Content-Type": XLSX_MIME_TYPE } }),
    ),
  );
  const downloads = captureDownloads();
  openImport();
  await userEvent.click(screen.getByRole("button", { name: zh.system.imports.download }));
  await waitFor(() =>
    expect(downloads.map((link) => link.download)).toEqual(["用户导入模板.xlsx"]),
  );
});

it("uploads one create-only workbook and tracks the accepted job through completion", async () => {
  const job = { jobId: 42, module: "users", fileName: "users.xlsx", policy: "error" } as const;
  const uploads: FormData[] = [];
  server.use(
    api.post("/api/users/import", async ({ request, response }) => {
      uploads.push(await request.formData());
      return response(202).json({ ...job, status: "pending" });
    }),
    api.get("/api/users/import/jobs/{jobId}", ({ response }) =>
      response(200).json({
        ...job,
        status: "completed",
        phase: null,
        totalRows: 2,
        processedRows: 2,
        importedCount: 2,
        createdCount: 2,
        updatedCount: 0,
        skippedCount: 0,
        failedRowCount: 0,
        errorCount: 0,
        errors: [],
        errorsTruncated: false,
        errorReportFileId: null,
        errorReportFileName: null,
        errorReportUploadFailed: false,
        errorCode: null,
        errorMessage: null,
        createdAt: "2026-10-01T00:00:00Z",
        finishedAt: "2026-10-01T00:00:02Z",
      }),
    ),
  );
  const close = openImport();
  const user = userEvent.setup();
  const file = new File(["workbook"], "users.xlsx", { type: XLSX_MIME_TYPE });
  fireEvent.change(
    screen.getByRole("dialog").querySelector<HTMLInputElement>("input[type=file]")!,
    { target: { files: [file] } },
  );
  await user.click(screen.getByRole("button", { name: zh.system.imports.start }));
  await screen.findByText(zh.system.imports.asyncQueued);
  expect(close).not.toHaveBeenCalled();
  expect(uploads).toHaveLength(1);
  expect(uploads[0]!.get("conflictPolicy")).toBe("error");
  const uploaded = uploads[0]!.get("file") as File;
  expect(uploaded.name).toBe("users.xlsx");
  expect(await uploaded.text()).toBe("workbook");
  await screen.findByText("新增 2 条，更新 0 条，跳过 0 条。", {}, { timeout: 4000 });
  expect(calls.filter((r) => new URL(r.url).pathname === "/api/users/import/jobs/42")).toHaveLength(
    1,
  );
});
