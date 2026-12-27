// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  IMPORT_CONFLICT_POLICIES,
  type ImportConflictPolicy,
  XLSX_MIME_TYPE,
} from "@tenson/shared";
import { cleanup, render as renderView, screen, fireEvent, waitFor } from "@testing-library/react";
import { act } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ImportDialog } from "@/components/table/import-dialog";
import messages from "@/i18n/messages/zh-CN";

import { captureDownloads } from "../support/downloads";
import { bindTestRegionalPreferences } from "../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../support/api-server"));

describe("Excel import conflict policies", () => {
  let container: HTMLDivElement;
  const client = new QueryClient();

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.body.appendChild(document.createElement("div"));
    return bindTestRegionalPreferences();
  });
  afterEach(() => {
    cleanup();
    client.clear();
    vi.unstubAllGlobals();
  });

  function render(
    policies: readonly ImportConflictPolicy[],
    canUpdate: boolean,
    requestImport: (
      file: File,
      policy: ImportConflictPolicy,
    ) => Promise<{ response: Response }> = async () => {
      throw new Error("Unexpected upload");
    },
  ) {
    renderView(
      <QueryClientProvider client={client}>
        <IntlProvider messages={messages} locale="zh-CN" timeZone="UTC">
          <ImportDialog
            templateUrl="/api/users/import/template"
            requestImport={requestImport}
            title="导入项目"
            description="按项目编码匹配。"
            open
            templateHelp="填写项目编码。"
            templateFileName="项目导入.xlsx"
            onOpenChange={() => {}}
            requestReport={async () => {
              throw new Error("Unexpected download");
            }}
            invalidateKeys={[]}
            policies={policies}
            canUpdate={canUpdate}
          />
        </IntlProvider>
      </QueryClientProvider>,
      { container },
    );
  }

  const radios = () => screen.queryAllByRole("radio");
  it("starts one template download for two immediate clicks and enables the button again", async () => {
    const pending = Promise.withResolvers<Response>();
    server.use(api.get("/api/users/import/template", () => pending.promise));
    const links = captureDownloads();
    render(["error"], false);

    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: messages.system.imports.download,
    });
    await act(async () => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe(messages.system.imports.downloading);
    await act(async () => {
      pending.resolve(new Response("template", { headers: { "content-type": XLSX_MIME_TYPE } }));
    });
    await waitFor(() => expect(links.map((link) => link.download)).toEqual(["项目导入.xlsx"]));
    expect(calls).toHaveLength(1);
    expect(button.disabled).toBe(false);
  });

  it("links the required upload title to the file control", async () => {
    render(["error"], false);
    const title = [...document.querySelectorAll('[data-required="true"]')].find((element) =>
      element.textContent?.includes(messages.system.imports.stepUpload),
    );
    expect(title?.id).toBeTruthy();
    expect(
      document.querySelector(`[aria-labelledby="${title!.id}"] input[type=file]`),
    ).not.toBeNull();
  });

  it("shows only enabled and authorized policies and starts with duplicate rejection", async () => {
    render(IMPORT_CONFLICT_POLICIES, false);
    expect(radios().map((radio) => radio.textContent)).toEqual(["报错", "跳过"]);
    expect(radios()[0]?.getAttribute("aria-checked")).toBe("true");
    render(["error"], true);
    expect(radios()).toHaveLength(0);
    render(["error", "update"], true);
    expect(radios().map((radio) => radio.textContent)).toEqual(["报错", "更新"]);
  });
  it.each([
    ["skip", "跳过", 0, 1, "新增 1 条，更新 0 条，跳过 1 条。"],
    ["update", "更新", 1, 0, "新增 1 条，更新 1 条，跳过 0 条。"],
    ["update", "更新", 0, 1, "新增 1 条，更新 0 条，跳过 1 条。"],
  ] as const)(
    "submits %s and shows committed counts",
    async (policy, label, updatedCount, skippedCount, summary) => {
      const uploads: { file: string; policy: ImportConflictPolicy }[] = [];
      render(IMPORT_CONFLICT_POLICIES, true, async (file, selected) => {
        uploads.push({ file: file.name, policy: selected });
        return {
          response: Response.json({
            totalRows: 2,
            importedCount: 1 + updatedCount,
            createdCount: 1,
            updatedCount,
            skippedCount,
          }),
        };
      });
      const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      fireEvent.click(screen.getByRole("radio", { name: label }));
      fireEvent.change(input, {
        target: { files: [new File(["data"], "projects.xlsx", { type: XLSX_MIME_TYPE })] },
      });
      await act(async () => {
        screen.getByRole("button", { name: messages.system.imports.start }).click();
      });
      expect(uploads).toEqual([{ file: "projects.xlsx", policy }]);
      expect(screen.getByText(summary).tagName).toBe("OUTPUT");
    },
  );
});
