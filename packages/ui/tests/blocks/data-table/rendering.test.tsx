import {
  createActionsColumn,
  createSelectionColumn,
  DataTable,
  type DataTableColumnDefList,
  DataTableContent,
  DataTableSelectionBar,
  type DataTableViewState,
} from "@workspace/ui/blocks/data-table";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

const defaultView: DataTableViewState = {
  density: "default",
  columnOrder: [],
  columnSizing: {},
  columnVisibility: {},
};

describe("<DataTable/> actions and view settings SSR contracts", () => {
  it.each([false, true])("labels button-only cells by value with virtualized=%s", (virtualized) => {
    const html = renderToStaticMarkup(
      <DataTable
        columns={[
          { accessorKey: "name" },
          {
            accessorKey: "count",
            meta: {
              getCellAriaLabel: (value) =>
                typeof value === "number" ? `查看 ${value} 项` : undefined,
            },
            cell: ({ row }) =>
              row.original.count === null ? (
                "—"
              ) : (
                <button type="button">{row.original.count}</button>
              ),
          },
        ]}
        data={[
          { name: "甲", count: 0 },
          { name: "乙", count: null },
        ]}
        virtualized={virtualized}
      >
        <DataTableContent />
      </DataTable>,
    );
    expect(html).toMatch(/<td[^>]*aria-label="查看 0 项"[^>]*><button/u);
    expect(html.match(/<td[^>]*aria-label=/gu)).toHaveLength(1);
  });

  it.each([
    ["zh-CN", "共选中 2 项，本页 0 项", "全选本页可选行"],
    ["en-US", "2 selected across pages, 0 on this page", "Select all available rows on this page"],
    ["ja-JP", "全ページで 2 件選択中（このページは 0 件）", "このページの選択可能な行をすべて選択"],
  ])(
    "keeps off-page selections visible and disables an unavailable page in %s",
    (locale, count, label) => {
      const html = renderToStaticMarkup(
        <DataTable
          columns={[createSelectionColumn<{ id: string }>(), { accessorKey: "id" }]}
          data={[{ id: "protected" }]}
          enableRowSelection={false}
          getRowId={(row) => row.id}
          locale={locale}
          manualPagination
          rowCount={50}
          rowSelection={{ first: true, second: true }}
        >
          <DataTableSelectionBar>Run</DataTableSelectionBar>
          <DataTableContent />
        </DataTable>,
      );
      expect(html).toContain(`aria-label="${count}"`);
      expect(html).toContain("Run");
      expect(html).toContain(`aria-label="${label}"`);
      expect(html.split("</thead>")[0]).toMatch(/<button[^>]*disabled=""/);
    },
  );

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
        data={[{ email: "private@example.test", name: "样例" }]}
        defaultViewState={{ density: "compact" }}
        viewState={{ ...defaultView, density: "comfortable", columnVisibility: { email: false } }}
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
    const customized = renderToStaticMarkup(
      <DataTable {...props} viewState={{ ...defaultView, columnSizing: { name: 280 } }} />,
    );
    const defaults = renderToStaticMarkup(
      <DataTable {...props} viewState={{ ...defaultView, columnSizing: { name: 160 } }} />,
    );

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
        viewState={{ ...defaultView, columnVisibility: { actions: false } }}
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

  it.each(["viewState", "defaultViewState"] as const)(
    "renders ordered header and body cells with %s",
    (property) => {
      const html = renderToStaticMarkup(
        <DataTable
          {...{ [property]: { ...defaultView, columnOrder } }}
          columns={columns}
          data={[row]}
          defaultColumnPinning={{ start: ["select"], end: ["actions"] }}
          showViewOptions
        />,
      );

      const [header, body] = html.split("</thead>");
      expect(header).toMatch(/选择列.*邮箱列.*姓名列.*操作列/);
      expect(body).toMatch(/选择按钮.*order@example\.test.*测试用户.*操作按钮/);
      if (property === "viewState") {
        expect(html).toContain("data-customized");
      } else {
        expect(html).not.toContain("data-customized");
      }
    },
  );

  it("does not mark an explicit definition-order state as customized", () => {
    const html = renderToStaticMarkup(
      <DataTable
        viewState={{ ...defaultView, columnOrder: ["select", "displayName", "email", "actions"] }}
        columns={columns}
        data={[row]}
        showViewOptions
      />,
    );
    expect(html).not.toContain("data-customized");
  });
});

describe("DataTable view snapshots", () => {
  it("aligns saved leaf IDs, keeps tools anchored, and bounds widths before rendering", () => {
    const row = { name: "Alpha", profile: { email: "beta@example.test" }, added: "Gamma" };
    const columns: DataTableColumnDefList<typeof row> = [
      { accessorKey: "name", minSize: 64, maxSize: 300 },
      { accessorKey: "added" },
      { header: "Profile", columns: [{ accessorKey: "profile.email", maxSize: 280 }] },
      createActionsColumn({ actions: [], emptyContent: "Action" }),
    ];
    const html = renderToStaticMarkup(
      <DataTable
        columns={columns}
        data={[row]}
        enableColumnResizing
        viewState={{
          density: "compact",
          columnVisibility: { name: false, added: false, profile_email: false, actions: false },
          columnOrder: ["actions", "profile_email", "removed", "name", "profile_email"],
          columnSizing: { name: 0, profile_email: 600, removed: 900 },
        }}
      />,
    );

    expect(html).toContain('data-density="compact"');
    expect(html).toContain("--data-table-column-name-width:64");
    expect(html).toContain("--data-table-column-profile_5f_email-width:280");
    expect(html.indexOf("beta@example.test")).toBeLessThan(html.indexOf("Alpha"));
    expect(html.indexOf("Alpha")).toBeLessThan(html.indexOf("Gamma"));
    expect(html.indexOf("Gamma")).toBeLessThan(html.indexOf("Action"));
  });
});
