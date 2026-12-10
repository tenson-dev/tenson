import {
  createActionsColumn,
  DataTable,
  type DataTableColumnDefList,
} from "@workspace/ui/blocks/data-table";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import zh from "../i18n/messages/zh-CN";
import { defineTableSearch, stringFilter } from "../lib/table-search";
import { FormDialog } from "./form-dialog";
import { AdminPage, ServerDataTable } from "./server-data-table";

const sampleTableSearch = defineTableSearch({
  sortBy: ["name"] as const,
  filters: { keyword: stringFilter },
});

describe("<AdminPage/>, <ServerDataTable/>, and <FormDialog/> SSR contracts", () => {
  it("renders mandatory <QueryErrorAlert> when isError is true and renders data rows cleanly", () => {
    const { tableState } = sampleTableSearch.createControls({}, () => {});

    const errorHtml = renderToStaticMarkup(
      <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
        <AdminPage description="页面说明" title="测试列表">
          <ServerDataTable
            columns={[{ accessorKey: "name", header: "名称" }]}
            data={undefined}
            errorMessage="加载测试数据失败"
            isError
            loading={false}
            onRetry={() => {}}
            searchPlaceholder="搜索名称..."
            tableState={tableState}
            total={0}
          />
        </AdminPage>
      </IntlProvider>,
    );

    expect(errorHtml).toContain("测试列表");
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain("加载测试数据失败");
    expect(errorHtml).toContain("重试");

    const loadedHtml = renderToStaticMarkup(
      <ServerDataTable
        columns={[{ accessorKey: "name", header: "名称" }]}
        data={[{ name: "演示项" }]}
        defaultDensity="compact"
        errorMessage="加载测试数据失败"
        isError={false}
        loading={false}
        onRetry={() => {}}
        searchPlaceholder="搜索名称..."
        tableState={tableState}
        total={1}
      />,
    );

    expect(loadedHtml).not.toContain('role="alert"');
    expect(loadedHtml).toContain("演示项");
    expect(loadedHtml).toContain('data-slot="data-table"');
    expect(loadedHtml).toContain('data-density="compact"');
    expect(loadedHtml).toContain('aria-haspopup="dialog"');
    expect(loadedHtml).toContain("视图设置");
    expect(loadedHtml).not.toContain("data-customized");
  });

  it("renders <FormDialog> submit labels and disables buttons while pending", () => {
    const html = renderToStaticMarkup(
      <FormDialog
        description="填写参数"
        onOpenChange={() => {}}
        onSubmit={() => {}}
        open
        pending
        submitLabel="保存"
        submitPendingLabel="保存中..."
        title="编辑参数"
      >
        <div>字段内容</div>
      </FormDialog>,
    );

    expect(html).toContain("编辑参数");
    expect(html).toContain("字段内容");
    expect(html).toContain("保存中...");
    expect(html).toContain("disabled");
  });
});

describe("<DataTable/> view settings SSR contract", () => {
  it.each([
    ["zh", "视图设置"],
    ["en", "View settings"],
    ["ja", "表示設定"],
  ] as const)(
    "names the view settings trigger in %s even without hideable columns",
    (locale, label) => {
      const html = renderToStaticMarkup(
        <DataTable
          columns={[{ accessorKey: "name", enableHiding: false }]}
          data={[{ name: "样例" }]}
          locale={locale}
          showViewOptions
        />,
      );

      expect(html).toContain('data-density="default"');
      expect(html).toContain('aria-haspopup="dialog"');
      expect(html).toContain(label);
      expect(html).not.toContain("data-customized");
    },
  );

  it("renders controlled density and announces when the view differs from defaults", () => {
    const html = renderToStaticMarkup(
      <DataTable
        columns={[{ accessorKey: "name" }, { accessorKey: "email" }]}
        columnVisibility={{ email: false }}
        data={[{ email: "private@example.test", name: "样例" }]}
        defaultDensity="compact"
        density="comfortable"
        showViewOptions
      />,
    );

    expect(html).toContain('data-density="comfortable"');
    expect(html).toContain('aria-description="已应用自定义视图"');
    expect(html).toContain("data-customized");
    expect(html).not.toContain("private@example.test");
  });

  it("marks column width overrides and leaves the configured default view unmarked", () => {
    const props = {
      columns: [{ accessorKey: "name", size: 160 }],
      data: [{ name: "样例" }],
      enableColumnResizing: true,
      showViewOptions: true,
    };
    const customized = renderToStaticMarkup(<DataTable {...props} columnSizing={{ name: 280 }} />);
    const defaults = renderToStaticMarkup(<DataTable {...props} columnSizing={{ name: 160 }} />);

    expect(customized).toContain("data-customized");
    expect(defaults).not.toContain("data-customized");
  });

  it("announces a hidden action column when its caller enabled hiding", () => {
    const html = renderToStaticMarkup(
      <DataTable
        columns={[
          { accessorKey: "name", header: "名称" },
          createActionsColumn({ actions: [], enableHiding: true }),
        ]}
        columnVisibility={{ actions: false }}
        data={[{ name: "样例" }]}
        showViewOptions
      />,
    );

    expect(html).toContain('aria-description="已应用自定义视图"');
    expect(html).not.toContain("操作");
  });

  it("renders a named resizing handle by default and allows the caller to disable it", () => {
    const { tableState } = sampleTableSearch.createControls({}, () => {});
    const props = {
      columns: [
        { accessorKey: "name", header: "名称" },
        createActionsColumn<{ name: string }>({ actions: [], header: "操作" }),
      ],
      data: [{ name: "样例" }],
      errorMessage: "",
      isError: false,
      loading: false,
      onRetry: () => {},
      tableState,
      total: 1,
    };
    const enabled = renderToStaticMarkup(<ServerDataTable {...props} />);
    const disabled = renderToStaticMarkup(
      <ServerDataTable {...props} enableColumnResizing={false} />,
    );

    expect(enabled).toMatch(
      /<button aria-label="调整「名称」列宽"[^>]*data-slot="data-table-resizer"[^>]*type="button"/,
    );
    expect(enabled).not.toContain('aria-label="调整「操作」列宽"');
    expect(disabled).not.toContain('data-slot="data-table-resizer"');
  });
});

describe("<DataTable/> column order SSR contract", () => {
  const row = { displayName: "测试用户", email: "order@example.test" };
  const columns = [
    { id: "select", header: "选择列", cell: () => "选择按钮", enableHiding: false },
    { accessorKey: "displayName", header: "姓名列" },
    { accessorKey: "email", header: "邮箱列" },
    { id: "actions", header: "操作列", cell: () => "操作按钮", enableHiding: false },
  ] satisfies DataTableColumnDefList<typeof row>;
  const columnOrder = ["select", "email", "displayName", "actions"];

  it.each(["columnOrder", "defaultColumnOrder"] as const)(
    "renders ordered header and body cells with %s",
    (property) => {
      const html = renderToStaticMarkup(
        <DataTable
          {...{ [property]: columnOrder }}
          columns={columns}
          data={[row]}
          defaultColumnPinning={{ start: ["select"], end: ["actions"] }}
          showViewOptions
        />,
      );

      const [header, body] = html.split("</thead>");
      expect(header).toMatch(/选择列.*邮箱列.*姓名列.*操作列/);
      expect(body).toMatch(/选择按钮.*order@example\.test.*测试用户.*操作按钮/);
      if (property === "columnOrder") {
        expect(html).toContain("data-customized");
      } else {
        expect(html).not.toContain("data-customized");
      }
    },
  );

  it("does not mark an explicit definition-order state as customized", () => {
    const html = renderToStaticMarkup(
      <DataTable
        columnOrder={["select", "displayName", "email", "actions"]}
        columns={columns}
        data={[row]}
        showViewOptions
      />,
    );
    expect(html).not.toContain("data-customized");
  });
});
