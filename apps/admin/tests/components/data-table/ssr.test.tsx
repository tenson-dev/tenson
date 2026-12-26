import { createActionsColumn } from "@tenson/ui/blocks/data-table";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import { FormDialog } from "@/components/form/form-dialog";
import { AdminPage, ServerDataTable } from "@/components/table/server-data-table";
import zh from "@/i18n/messages/zh-CN";
import { defineTableSearch, stringFilter } from "@/lib/table/table-search";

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
