// @vitest-environment happy-dom
import { USER_EXPORT_COLUMNS } from "@workspace/shared";
import { DataTable } from "@workspace/ui/blocks/data-table";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TableExportButton } from "@/components/table-export-button";
import messages from "@/i18n/messages/zh-CN";

describe("Table export", () => {
  let root: Root;
  let container: HTMLElement;
  const submit = vi.fn(async () => {});

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    submit.mockClear();
    vi.unstubAllGlobals();
  });

  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((el) => el.textContent === label)!;
  const click = (label: string) => act(async () => button(label).click());

  const render = async (ids: string[], unmappedOnly = false) => {
    // 即使工具列与映射键同名，勾选列和操作列也不应参与导出。
    const pageColumns = { ...USER_EXPORT_COLUMNS, select: ["name"], actions: ["status"] } as const;
    const options = { pageColumns, pending: false, onExport: submit };
    const columns = unmappedOnly
      ? ["display"]
      : ["select", "name", "display", "username", "roles", "status", "phoneMasked", "actions"];
    await act(async () =>
      root.render(
        <IntlProvider messages={messages} locale="zh-CN" timeZone="UTC">
          <UiLocaleProvider locale="zh-CN">
            <DataTable
              columns={columns.map((id) => ({
                id,
                header: id,
                meta: { toolColumn: id === "select" || id === "actions" },
              }))}
              data={[]}
              defaultColumnPinning={
                unmappedOnly ? undefined : { start: ["select", "roles"], end: ["name", "actions"] }
              }
              defaultViewState={{
                columnOrder: [
                  "select",
                  "name",
                  "display",
                  "status",
                  "username",
                  "roles",
                  "phoneMasked",
                  "actions",
                ],
                columnVisibility: { phoneMasked: false },
              }}
            >
              <TableExportButton {...options} rows={{ kind: "filtered" }} />
              <TableExportButton {...options} rows={{ kind: "selected", ids }} />
            </DataTable>
          </UiLocaleProvider>
        </IntlProvider>,
      ),
    );
  };

  it("uses pinned and reordered visible business columns and resets each entry to standard", async () => {
    await render(["b", "a"]);
    await click("导出已选 2 条");
    expect(button("标准列").getAttribute("aria-checked")).toBe("true");
    await click("当前可见列");
    await click("确认导出");
    expect(submit).toHaveBeenCalledWith({
      rows: { kind: "selected", ids: ["b", "a"] },
      columns: { kind: "visible", ids: ["roles", "status", "username", "name"] },
    });
    await click("导出已选 2 条");
    expect(button("标准列").getAttribute("aria-checked")).toBe("true");
    await click("取消");
    await click("导出筛选结果");
    await click("确认导出");
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenLastCalledWith({
      rows: { kind: "filtered" },
      columns: { kind: "standard" },
    });
  });

  it("explains when only unmapped columns remain and still exports standard columns", async () => {
    await render(["a"], true);
    await click("导出筛选结果");
    expect(button("当前可见列").disabled).toBe(true);
    expect(document.body.textContent).toContain("当前没有可导出的可见列");
    await click("确认导出");
    expect(submit).toHaveBeenCalledWith({
      rows: { kind: "filtered" },
      columns: { kind: "standard" },
    });
  });

  it("submits every ID at the limit and disables only selected export above it", async () => {
    const ids = Array.from({ length: 5000 }, (_, index) => String(index));
    await render(ids);
    await click("导出已选 5,000 条");
    await click("确认导出");
    expect(submit).toHaveBeenCalledWith({
      rows: { kind: "selected", ids },
      columns: { kind: "standard" },
    });
    await render([...ids, "extra"]);
    expect(button("导出已选 5,001 条").disabled).toBe(true);
    expect(document.body.textContent).toContain("一次最多导出 5,000 条已选记录");
    await click("导出筛选结果");
    await click("确认导出");
    expect(submit).toHaveBeenLastCalledWith({
      rows: { kind: "filtered" },
      columns: { kind: "standard" },
    });
  });
});
