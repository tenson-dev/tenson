import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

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
      </AdminPage>,
    );

    expect(errorHtml).toContain("测试列表");
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain("加载测试数据失败");
    expect(errorHtml).toContain("重试");

    const loadedHtml = renderToStaticMarkup(
      <ServerDataTable
        columns={[{ accessorKey: "name", header: "名称" }]}
        data={[{ name: "演示项" }]}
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
