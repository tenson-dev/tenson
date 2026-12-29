// @vitest-environment happy-dom
import { DeptTreeSelect } from "@tenson/ui/blocks/dept-tree-select";
import { cleanup, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";

const agent = createAgent();
afterEach(cleanup);

function Departments() {
  const [selected, setSelected] = useState<number | null>(null);
  return (
    <DeptTreeSelect
      locale="en-US"
      nodes={[
        {
          id: 1,
          parentId: null,
          name: "Operations",
          children: [{ id: 2, parentId: 1, name: "Support" }],
        },
        { id: 3, parentId: null, name: "Design" },
      ]}
      value={selected}
      onChange={setSelected}
      allowClear
    />
  );
}

it("lets an agent filter, select and clear a Department without changing tree focus order", async () => {
  render(<Departments />);
  const labels = agent.snapshot().map((entry) => entry.label);
  expect(labels).toEqual(
    expect.arrayContaining([
      "Search departments...",
      "All departments",
      "Select Operations (#1)",
      "Select Support (#2)",
      "Select Design (#3)",
    ]),
  );
  const select = await agent.act({
    steps: [
      { ref: "Search departments...", action: "setValue", args: ["Supp"] },
      { ref: "Select Support (#2)", action: "press" },
    ],
  });
  expect(select.ok, select.error?.message).toBe(true);
  expect(screen.queryByRole("treeitem", { name: "Design (#3)" })).toBeNull();
  const support = screen.getByRole("treeitem", { name: "Support (#2)", selected: true });
  expect(screen.getByRole("button", { name: "Select Support (#2)" }).tabIndex).toBe(-1);
  const clear = await agent.act({ steps: [{ ref: "All departments", action: "press" }] });
  expect(clear.ok, clear.error?.message).toBe(true);
  expect(support.getAttribute("aria-selected")).toBe("false");
});

it("keeps expanding a Department distinct from selecting it", async () => {
  render(<Departments />);
  expect(agent.snapshot().map((entry) => entry.label)).toContain(
    "Collapse subdepartments Operations (#1)",
  );
  const collapse = await agent.act({
    steps: [{ ref: "Collapse subdepartments Operations (#1)", action: "press" }],
  });
  expect(collapse.ok, collapse.error?.message).toBe(true);
  expect(screen.queryByRole("treeitem", { name: "Support (#2)" })).toBeNull();
  const select = await agent.act({
    steps: [
      { ref: "Expand subdepartments Operations (#1)", action: "press" },
      { ref: "Select Operations (#1)", action: "press" },
    ],
  });
  expect(select.ok, select.error?.message).toBe(true);
  expect(
    screen.getByRole("treeitem", { name: "Operations (#1)", selected: true, expanded: true }),
  ).toBeTruthy();
});

it("identifies each branch and preserves disabled status on the tree item", async () => {
  render(
    <DeptTreeSelect
      locale="zh-CN"
      nodes={[
        {
          id: 1,
          parentId: null,
          name: "研发部",
          children: [{ id: 2, parentId: 1, name: "开发组" }],
        },
        {
          id: 3,
          parentId: null,
          name: "运营部",
          children: [{ id: 4, parentId: 3, name: "支持组", status: "disabled" }],
        },
      ]}
      disabledIds={new Set([4])}
      value={null}
      onChange={() => {}}
    />,
  );
  const labels = agent
    .snapshot()
    .filter((entry) => !entry.offPage)
    .map((entry) => entry.label);
  expect(labels).toEqual(
    expect.arrayContaining(["折叠子部门 研发部 (#1)", "折叠子部门 运营部 (#3)"]),
  );
  expect(screen.getByRole("button", { name: "选择 支持组 停用 (#4)" })).toBeTruthy();
  const result = await agent.act({ steps: [{ ref: "折叠子部门 研发部 (#1)", action: "press" }] });
  expect(result.ok, result.error?.message).toBe(true);
  expect(screen.queryByRole("treeitem", { name: "开发组 (#2)" })).toBeNull();
  expect(
    screen.getByRole("treeitem", { name: "支持组 停用 (#4)" }).getAttribute("aria-disabled"),
  ).toBe("true");
});

it("distinguishes a Department checkbox from its disclosure in multiple mode", async () => {
  function Tree() {
    const [value, setValue] = useState<number[]>([]);
    return (
      <DeptTreeSelect
        locale="ja-JP"
        mode="multiple"
        nodes={[
          {
            id: 1,
            parentId: null,
            name: "開発部",
            children: [{ id: 2, parentId: 1, name: "設計課" }],
          },
        ]}
        value={value}
        onChange={setValue}
      />
    );
  }
  render(<Tree />);
  expect(agent.snapshot().map((entry) => entry.label)).toEqual(
    expect.arrayContaining([
      "子部署を折りたたむ 開発部 (#1)",
      "開発部 (#1) を選択",
      "設計課 (#2) を選択",
    ]),
  );
  const result = await agent.act({
    steps: [
      { ref: "開発部 (#1) を選択", action: "setChecked", args: [true] },
      { ref: "設計課 (#2) を選択", action: "setChecked", args: [true] },
    ],
  });
  expect(result.ok, result.error?.message).toBe(true);
  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(2);
});

it.each(["single", "multiple"] as const)(
  "keeps same-name and similar Departments addressable in %s mode after filtering and sorting",
  async (mode) => {
    const nodes = [
      { id: 4, parentId: null, name: "Sales", children: [{ id: 5, parentId: 4, name: "East" }] },
      { id: 8, parentId: null, name: "Sales", children: [{ id: 9, parentId: 8, name: "West" }] },
      { id: 12, parentId: null, name: "Sales support" },
    ];
    function Tree({ reversed = false }: { reversed?: boolean }) {
      const [selected, setSelected] = useState<number | null>(null);
      const [checked, setChecked] = useState<number[]>([]);
      const items = reversed ? nodes.toReversed() : nodes;
      return mode === "single" ? (
        <DeptTreeSelect locale="en-US" nodes={items} value={selected} onChange={setSelected} />
      ) : (
        <DeptTreeSelect
          locale="en-US"
          mode="multiple"
          nodes={items}
          value={checked}
          onChange={setChecked}
        />
      );
    }
    const { rerender } = render(<Tree />);
    const press = async (ref: string) => {
      const result = await agent.act({ steps: [{ ref, action: "press" }] });
      expect(result.ok, result.error?.message).toBe(true);
    };
    const labels = agent
      .snapshot()
      .filter((entry) => !entry.offPage)
      .map((entry) => entry.label);
    expect(labels).toEqual(
      expect.arrayContaining([
        "Select Sales (#4)",
        "Select Sales (#8)",
        "Select Sales support (#12)",
        "Collapse subdepartments Sales (#4)",
        "Collapse subdepartments Sales (#8)",
      ]),
    );
    await press("Collapse subdepartments Sales (#8)");
    expect(screen.queryByText("West")).toBeNull();
    expect(screen.getByText("East")).toBeTruthy();
    rerender(<Tree reversed />);
    await press("Expand subdepartments Sales (#8)");
    expect(screen.getByText("West")).toBeTruthy();
    const result = await agent.act({
      steps: [
        { ref: "Search departments...", action: "setValue", args: ["West"] },
        mode === "single"
          ? { ref: "Select Sales (#8)", action: "press" }
          : { ref: "Select Sales (#8)", action: "setChecked", args: [true] },
        { ref: "Search departments...", action: "setValue", args: [""] },
      ],
    });
    expect(result.ok, result.error?.message).toBe(true);
    expect(screen.getByRole("treeitem", { name: "Sales (#8)", selected: true })).toBeTruthy();
    expect(screen.getByRole("treeitem", { name: "Sales (#4)", selected: false })).toBeTruthy();
  },
);
