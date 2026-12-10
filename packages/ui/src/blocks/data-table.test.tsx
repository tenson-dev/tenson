import {
  createActionsColumn,
  DataTable,
  type DataTableColumnDefList,
  DataTableContent,
} from "@workspace/ui/blocks/data-table";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

describe("<DataTable/> actions and view settings SSR contracts", () => {
  it("renders createActionsColumn emptyContent when a row has no visible actions", () => {
    interface RowItem {
      id: string;
      protected: boolean;
    }

    const columns = [
      { accessorKey: "id", header: "ID" },
      createActionsColumn<RowItem>({
        header: "操作",
        maxInline: 1,
        emptyContent: (row) => (row.original.protected ? <span>受保护</span> : null),
        actions: (row) =>
          row.original.protected ? [] : [{ id: "edit", label: "编辑", onSelect: () => {} }],
      }),
    ];

    const html = renderToStaticMarkup(
      <DataTable
        columns={columns}
        data={[
          { id: "admin", protected: true },
          { id: "alice", protected: false },
        ]}
        enablePagination={false}
        enableSorting={false}
      >
        <DataTableContent />
      </DataTable>,
    );

    expect(html).toContain("受保护");
    expect(html).toContain("编辑");
  });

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
