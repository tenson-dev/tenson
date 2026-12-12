// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  IMPORT_CONFLICT_POLICIES,
  type ImportConflictPolicy,
  XLSX_MIME_TYPE,
} from "@workspace/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ImportDialog } from "@/components/import-dialog";
import messages from "@/i18n/messages/zh-CN";

import { captureDownloads } from "../support/downloads";
import { bindTestRegionalPreferences } from "../support/regional-preferences";

vi.mock("@/lib/api", async () => {
  const { createExcelTestClient } = await import("../support/excel-client");
  return { apiFetchClient: createExcelTestClient((request) => globalThis.fetch(request)) };
});

describe("Excel import conflict policies", () => {
  let root: Root;
  let container: HTMLElement;
  const client = new QueryClient();

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    return bindTestRegionalPreferences();
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    client.clear();
    vi.unstubAllGlobals();
  });

  async function render(
    policies: readonly ImportConflictPolicy[],
    canUpdate: boolean,
    requestImport: (
      file: File,
      policy: ImportConflictPolicy,
    ) => Promise<{ response: Response }> = async () => {
      throw new Error("Unexpected upload");
    },
  ) {
    await act(async () =>
      root.render(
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
      ),
    );
  }

  const radios = () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')];
  it("starts one template download for two immediate clicks and enables the button again", async () => {
    const pending = Promise.withResolvers<Response>();
    const fetch = vi.fn(() => pending.promise);
    vi.stubGlobal("fetch", fetch);
    const links = captureDownloads();
    await render(["error"], false);

    const button = [...document.querySelectorAll("button")].find(
      (element) => element.textContent === messages.system.imports.download,
    )!;
    await act(async () => {
      button.click();
      button.click();
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe(messages.system.imports.downloading);
    await act(async () => {
      pending.resolve(new Response("template", { headers: { "content-type": XLSX_MIME_TYPE } }));
    });
    expect(links.map((link) => link.download)).toEqual(["项目导入.xlsx"]);
    expect(button.disabled).toBe(false);
  });

  it("links the required upload title to the file control", async () => {
    await render(["error"], false);
    const title = [...document.querySelectorAll('[data-required="true"]')].find((element) =>
      element.textContent?.includes(messages.system.imports.stepUpload),
    );
    expect(title?.id).toBeTruthy();
    expect(
      document.querySelector(`[aria-labelledby="${title!.id}"] input[type=file]`),
    ).not.toBeNull();
  });

  it("shows only enabled and authorized policies and starts with duplicate rejection", async () => {
    await render(IMPORT_CONFLICT_POLICIES, false);
    expect(radios().map((radio) => radio.textContent)).toEqual(["报错", "跳过"]);
    expect(radios()[0]?.getAttribute("aria-checked")).toBe("true");
    await render(["error"], true);
    expect(radios()).toHaveLength(0);
    await render(["error", "update"], true);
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
      await render(IMPORT_CONFLICT_POLICIES, true, async (file, selected) => {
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
      const files = new DataTransfer();
      files.items.add(new File(["data"], "projects.xlsx", { type: XLSX_MIME_TYPE }));
      await act(async () => {
        radios()
          .find((radio) => radio.textContent === label)!
          .click();
        input.files = files.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await act(async () => {
        document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
      });
      expect(uploads).toEqual([{ file: "projects.xlsx", policy }]);
      expect(document.querySelector("output")?.textContent).toBe(summary);
    },
  );
});
