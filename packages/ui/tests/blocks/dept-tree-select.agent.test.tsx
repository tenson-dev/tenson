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
      "Select Operations",
      "Select Support",
      "Select Design",
    ]),
  );
  const select = await agent.act({
    steps: [
      { ref: "Search departments...", action: "setValue", args: ["Supp"] },
      { ref: "Select Support", action: "press" },
    ],
  });
  expect(select.ok, select.error?.message).toBe(true);
  expect(screen.queryByRole("treeitem", { name: "Design" })).toBeNull();
  const support = screen.getByRole("treeitem", { name: "Support", selected: true });
  expect(screen.getByRole("button", { name: "Select Support" }).tabIndex).toBe(-1);
  const clear = await agent.act({ steps: [{ ref: "All departments", action: "press" }] });
  expect(clear.ok, clear.error?.message).toBe(true);
  expect(support.getAttribute("aria-selected")).toBe("false");
});

it("keeps expanding a Department distinct from selecting it", async () => {
  render(<Departments />);
  expect(agent.snapshot().map((entry) => entry.label)).toContain(
    "Collapse subdepartments (Operations)",
  );
  const collapse = await agent.act({
    steps: [{ ref: "Collapse subdepartments (Operations)", action: "press" }],
  });
  expect(collapse.ok, collapse.error?.message).toBe(true);
  expect(screen.queryByRole("treeitem", { name: "Support" })).toBeNull();
  const select = await agent.act({
    steps: [
      { ref: "Expand subdepartments (Operations)", action: "press" },
      { ref: "Select Operations", action: "press" },
    ],
  });
  expect(select.ok, select.error?.message).toBe(true);
  expect(
    screen.getByRole("treeitem", { name: "Operations", selected: true, expanded: true }),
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
  expect(labels).toEqual(expect.arrayContaining(["折叠子部门 (研发部)", "折叠子部门 (运营部)"]));
  const result = await agent.act({ steps: [{ ref: "折叠子部门 (研发部)", action: "press" }] });
  expect(result.ok, result.error?.message).toBe(true);
  expect(screen.queryByRole("treeitem", { name: "开发组" })).toBeNull();
  expect(screen.getByRole("treeitem", { name: "支持组 停用" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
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
    expect.arrayContaining(["子部署を折りたたむ (開発部)", "開発部 を選択", "設計課 を選択"]),
  );
  const result = await agent.act({
    steps: [
      { ref: "開発部 を選択", action: "setChecked", args: [true] },
      { ref: "設計課 を選択", action: "setChecked", args: [true] },
    ],
  });
  expect(result.ok, result.error?.message).toBe(true);
  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(2);
});
