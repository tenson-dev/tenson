// @vitest-environment happy-dom
import { useTable } from "@tanstack/react-table";
import {
  createActionsColumn,
  createExpandColumn,
  DataTable,
  DataTableContent,
  dataTableFeatures,
  DataTableColumnHeader,
  DataTableRowActions,
} from "@tenson/ui/blocks/data-table";
import { createTreeColumn, TreeTableCell } from "@tenson/ui/blocks/tree-table";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import { cleanup, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, it, vi } from "vitest";

const agent = createAgent();
afterEach(cleanup);

const rows = [{ name: "Alpha" }, { name: "Beta" }];
const labels = () =>
  agent
    .snapshot()
    .filter((entry) => !entry.offPage)
    .map((entry) => entry.label);

function expectLabels(expected: string[]) {
  const actual = labels();
  expect(actual).toHaveLength(expected.length);
  expect(actual).toEqual(expect.arrayContaining(expected));
}

it.each([
  ["zh-CN", "编辑", "编辑 Alpha", "编辑 Beta", "Alpha 的操作", "Beta 的操作", "复制"],
  ["en-US", "Edit", "Edit Alpha", "Edit Beta", "Actions for Alpha", "Actions for Beta", "Copy"],
  ["ja-JP", "編集", "Alpha を編集", "Beta を編集", "Alpha の操作", "Beta の操作", "コピー"],
])(
  "distinguishes inline and menu actions on separate rows in %s",
  async (locale, edit, editAlpha, editBeta, alphaMenu, betaMenu, copy) => {
    const edited = vi.fn();
    const copied = vi.fn();
    render(
      <>
        {rows.map((row) => (
          <DataTableRowActions
            key={row.name}
            row={row}
            rowLabel={row.name}
            locale={locale}
            maxInline={1}
            actions={[
              { label: edit, onSelect: edited },
              { label: copy, onSelect: copied },
            ]}
          />
        ))}
      </>,
    );
    expectLabels([editAlpha, editBeta, alphaMenu, betaMenu]);
    expect(screen.getByRole("button", { name: editBeta }).textContent).toBe(edit);
    const result = await agent.act({
      steps: [
        { ref: editBeta, action: "press" },
        { ref: alphaMenu, action: "press", args: [copy] },
      ],
    });
    expect(result.ok, result.error?.message).toBe(true);
    expect(edited).toHaveBeenCalledExactlyOnceWith(rows[1]);
    expect(copied).toHaveBeenCalledExactlyOnceWith(rows[0]);
  },
);

it("uses generic actions for a blank row label and trims a resolved row name", () => {
  const props = {
    row: rows[0]!,
    locale: "en-US",
    maxInline: 1,
    actions: [
      { label: "Edit", onSelect: vi.fn() },
      { label: "Copy", onSelect: vi.fn() },
    ],
  };
  const { rerender } = render(<DataTableRowActions {...props} rowLabel="   " />);
  expectLabels(["Edit", "Row actions"]);
  rerender(<DataTableRowActions {...props} rowLabel={() => "  "} />);
  expectLabels(["Edit", "Row actions"]);
  rerender(<DataTableRowActions {...props} rowLabel={(row) => "  " + row.name + "  "} />);
  expectLabels(["Edit Alpha", "Actions for Alpha"]);
});

it("uses the table Locale and row when a column supplies a naming function", async () => {
  const edit = vi.fn();
  render(
    <DataTable
      locale="en-US"
      columns={[
        { accessorKey: "name" },
        createActionsColumn<{ name: string }>({
          rowLabel: (row) => row.original.name,
          maxInline: 1,
          actions: [
            { label: "Edit", onSelect: (row) => edit(row.original.name) },
            { label: "Copy", onSelect: vi.fn() },
          ],
        }),
      ]}
      data={rows}
      enablePagination={false}
    >
      <DataTableContent />
    </DataTable>,
  );
  expectLabels(["Actions for Alpha", "Actions for Beta", "Edit Alpha", "Edit Beta"]);
  const result = await agent.act({ steps: [{ ref: "Edit Alpha", action: "press" }] });
  expect(result.ok, result.error?.message).toBe(true);
  expect(edit).toHaveBeenCalledExactlyOnceWith("Alpha");
});

it("exposes one menu per column and applies the selected sort direction", async () => {
  render(
    <DataTable
      locale="en-US"
      columns={[
        {
          accessorKey: "name",
          header: ({ column }) => (
            <DataTableColumnHeader column={column} mode="menu" title="Name" />
          ),
        },
      ]}
      data={rows}
      enablePagination={false}
      enableSorting
    >
      <DataTableContent />
    </DataTable>,
  );
  expectLabels(["Name"]);
  const result = await agent.act({
    steps: [{ ref: "Name", action: "press", args: ["Sort descending"] }],
  });
  expect(result.ok, result.error?.message).toBe(true);
  expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["Beta", "Alpha"]);
});

it("lets an agent reverse sorting by pressing the named toggle header", async () => {
  render(
    <DataTable
      columns={[
        {
          accessorKey: "name",
          header: ({ column }) => <DataTableColumnHeader column={column} title="Name" />,
        },
      ]}
      data={rows}
      enablePagination={false}
      enableSorting
    >
      <DataTableContent />
    </DataTable>,
  );
  expect(labels()).toContain("Name");
  const result = await agent.act({
    steps: [
      { ref: "Name", action: "press" },
      { ref: "Name", action: "press" },
    ],
  });
  expect(result.ok, result.error?.message).toBe(true);
  expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["Beta", "Alpha"]);
});

it.each([
  ["zh-CN", "展开 Alpha", "展开 Beta", "折叠 Beta", "展开所有行", "收起所有行"],
  ["en-US", "Expand Alpha", "Expand Beta", "Collapse Beta", "Expand all rows", "Collapse all rows"],
  [
    "ja-JP",
    "Alpha を展開",
    "Beta を展開",
    "Beta を折りたたむ",
    "すべての行を展開",
    "すべての行を折りたたむ",
  ],
])(
  "opens a named detail panel and toggles all rows in %s",
  async (locale, alpha, beta, collapseBeta, expandAll, collapseAll) => {
    render(
      <DataTable
        locale={locale}
        columns={[
          createExpandColumn<{ name: string }>({
            showExpandAll: true,
            rowLabel: (row) => row.original.name,
          }),
          { accessorKey: "name" },
        ]}
        data={rows}
        enablePagination={false}
        renderSubComponent={({ row }) => <div>{row.original.name} details</div>}
      >
        <DataTableContent />
      </DataTable>,
    );
    expectLabels([alpha, beta, expandAll]);
    const open = await agent.act({ steps: [{ ref: beta, action: "press" }] });
    expect(open.ok, open.error?.message).toBe(true);
    expect(screen.getByText("Beta details")).toBeTruthy();
    expect(screen.queryByText("Alpha details")).toBeNull();
    expect(labels()).toContain(collapseBeta);
    const toggle = await agent.act({
      steps: [
        { ref: collapseBeta, action: "press" },
        { ref: expandAll, action: "press" },
        { ref: collapseAll, action: "press" },
      ],
    });
    expect(toggle.ok, toggle.error?.message).toBe(true);
    expect(screen.queryByText(/details/)).toBeNull();
  },
);

it.each([
  ["zh-CN", "展开 Alpha", "展开 Beta", "折叠 Alpha"],
  ["en-US", "Expand Alpha", "Expand Beta", "Collapse Alpha"],
  ["ja-JP", "Alpha を展開", "Beta を展開", "Alpha を折りたたむ"],
])(
  "names each tree disclosure in %s and expands only its own children",
  async (locale, alpha, beta, collapseAlpha) => {
    type Node = { name: string; children?: Node[] };
    const data = rows.map(({ name }) => ({ name, children: [{ name: name + " child" }] }));
    render(
      <DataTable<Node>
        locale={locale}
        columns={[
          createTreeColumn<Node>({
            header: "Name",
            accessorKey: "name",
            rowLabel: (row) => row.original.name,
          }),
        ]}
        data={data}
        getSubRows={(row) => row.children}
        enablePagination={false}
      >
        <DataTableContent />
      </DataTable>,
    );
    expectLabels([alpha, beta]);
    const open = await agent.act({ steps: [{ ref: alpha, action: "press" }] });
    expect(open.ok, open.error?.message).toBe(true);
    expect(screen.getByText("Alpha child")).toBeTruthy();
    expect(screen.queryByText("Beta child")).toBeNull();
    expectLabels([collapseAlpha, beta]);
    const close = await agent.act({ steps: [{ ref: collapseAlpha, action: "press" }] });
    expect(close.ok, close.error?.message).toBe(true);
    expect(screen.queryByText("Alpha child")).toBeNull();
  },
);

it("keeps the original menu name without a row label and prioritizes a caller's triggerLabel", async () => {
  const copy = vi.fn();
  const actions = [{ label: "Copy", onSelect: copy }];
  const { rerender } = render(
    <DataTableRowActions row={rows[0]} locale="en-US" actions={actions} />,
  );
  expect(labels()).toEqual(["Row actions"]);
  rerender(
    <DataTableRowActions
      row={rows[0]}
      rowLabel="Alpha"
      triggerLabel="Alpha options"
      locale="en-US"
      actions={actions}
    />,
  );
  expect(labels()).toEqual(["Alpha options"]);
  const result = await agent.act({
    steps: [{ ref: "Alpha options", action: "press", args: ["Copy"] }],
  });
  expect(result.ok, result.error?.message).toBe(true);
  expect(copy).toHaveBeenCalledExactlyOnceWith(rows[0]);
});

it.each([
  ["zh-CN", "展开行", "收起行"],
  ["en-US", "Expand row", "Collapse row"],
  ["ja-JP", "行を展開", "行を折りたたむ"],
])(
  "uses the page locale for an independent tree cell without a row label in %s",
  async (locale, expand, collapse) => {
    function Tree() {
      const table = useTable({
        features: dataTableFeatures,
        columns: [{ accessorKey: "name" }],
        data: rows,
        getRowCanExpand: () => true,
      });
      return <TreeTableCell row={table.getRowModel().rows[0]!}>Alpha</TreeTableCell>;
    }
    render(
      <UiLocaleProvider locale={locale}>
        <Tree />
      </UiLocaleProvider>,
    );
    expectLabels([expand]);
    const result = await agent.act({ steps: [{ ref: expand, action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
    expectLabels([collapse]);
  },
);
