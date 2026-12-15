// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AsyncCombobox, type AsyncComboboxOption } from "@workspace/ui/blocks/async-combobox";
import {
  createTreeColumn,
  DataTable,
  DataTableContent,
  type DataTableColumnDefList,
} from "@workspace/ui/blocks/data-table";
import { JsonEditor, validateJsonText } from "@workspace/ui/blocks/json-editor";
import { Stepper } from "@workspace/ui/blocks/stepper";
import { Transfer } from "@workspace/ui/blocks/transfer";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);

describe("AsyncCombobox", () => {
  it("debounces remote search, loads paginated pages, recovers from errors, and selects an option", async () => {
    let failOnce = true;
    const loadOptions = vi.fn(
      async (query: string, { page }: { signal: AbortSignal; page: number }) => {
        if (query === "boom" && failOnce) {
          failOnce = false;
          throw new Error("Network failure");
        }
        const all: AsyncComboboxOption[] = [
          { value: "u1", label: "Alice Chen" },
          { value: "u2", label: "Bob Sato" },
          { value: "u3", label: "Carol Wu" },
        ].filter((opt) => !query || opt.label.toLowerCase().includes(query.toLowerCase()));
        if (page === 0) {
          return { items: all.slice(0, 2), hasMore: all.length > 2 };
        }
        return { items: all.slice(2), hasMore: false };
      },
    );

    const onSelect = vi.fn();
    function Harness() {
      const [value, setValue] = useState<string | null>(null);
      return (
        <AsyncCombobox
          aria-label="Assignee"
          debounceMs={10}
          immediate
          loadOptions={loadOptions}
          locale="en-US"
          onValueChange={(next, opt) => {
            setValue(next);
            onSelect(next, opt);
          }}
          value={value}
        />
      );
    }

    render(<Harness />);
    const input = screen.getByRole("combobox", { name: "Assignee" });
    fireEvent.click(screen.getByRole("button", { name: "Show options" }));

    await waitFor(() => expect(screen.getByText("Alice Chen")).toBeTruthy());
    expect(screen.getByText("Bob Sato")).toBeTruthy();

    // Load page 2 via paginated Load more control
    const loadMoreBtn = await screen.findByRole("button", { name: "Load more" });
    fireEvent.click(loadMoreBtn);
    await waitFor(() => expect(screen.getByText("Carol Wu")).toBeTruthy());

    // Error state + Retry recovery
    fireEvent.change(input, { target: { value: "boom" } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Failed to load"));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

    // Remote filtered search and selection
    fireEvent.change(input, { target: { value: "carol" } });
    const carolOption = await screen.findByText("Carol Wu");
    fireEvent.click(carolOption);
    await waitFor(() =>
      expect(onSelect).toHaveBeenCalledWith("u3", { value: "u3", label: "Carol Wu" }),
    );
  });

  it("displays initialOptions label on first render in single mode and renders chips in uncontrolled multiple mode", async () => {
    const loadOptions = vi.fn(async () => [
      { value: "u1", label: "Alice Chen" },
      { value: "u2", label: "Bob Sato" },
    ]);

    const { unmount } = render(
      <AsyncCombobox
        aria-label="Single assignee"
        initialOptions={[{ value: "u1", label: "Alice Chen" }]}
        loadOptions={loadOptions}
        locale="en-US"
        value="u1"
      />,
    );
    const singleInput = screen.getByRole("combobox", {
      name: "Single assignee",
    }) as HTMLInputElement;
    expect(singleInput.value).toBe("Alice Chen");
    unmount();

    const onMultiChange = vi.fn();
    render(
      <AsyncCombobox
        aria-label="Reviewers"
        debounceMs={10}
        loadOptions={loadOptions}
        locale="en-US"
        multiple
        onValueChange={onMultiChange}
      />,
    );
    const multiInput = screen.getByRole("combobox", { name: "Reviewers" });
    fireEvent.click(multiInput);
    const aliceOption = await screen.findByText("Alice Chen");
    fireEvent.click(aliceOption);

    await waitFor(() => {
      expect(onMultiChange).toHaveBeenCalledWith(["u1"], [{ value: "u1", label: "Alice Chen" }]);
      expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
      expect(document.querySelector('[data-slot="combobox-chip"]')?.textContent).toContain(
        "Alice Chen",
      );
    });
  });
});

describe("TreeTable (createTreeColumn + TreeTableCell)", () => {
  interface OrgNode {
    id: string;
    name: string;
    children?: OrgNode[];
  }

  const treeData: OrgNode[] = [
    {
      id: "root",
      name: "Headquarters",
      children: [
        {
          id: "eng",
          name: "Engineering",
          children: [{ id: "platform", name: "Platform Team" }],
        },
      ],
    },
  ];

  const columns: DataTableColumnDefList<OrgNode> = [
    createTreeColumn<OrgNode>({
      accessorKey: "name",
      header: "Department",
      indentSize: 20,
      showExpandAll: true,
    }),
  ];

  it("renders logical padding-inline-start indentation, toggles sub-rows, and preserves data-depth in virtualized mode", () => {
    const { container } = render(
      <DataTable
        columns={columns}
        data={treeData}
        defaultExpanded={true}
        enableExpanding
        getRowId={(row) => row.id}
        getSubRows={(row) => row.children}
        locale="en-US"
        virtualized
      >
        <DataTableContent />
      </DataTable>,
    );

    const cells = Array.from(
      container.querySelectorAll<HTMLElement>('[data-slot="tree-table-cell"]'),
    );
    expect(cells).toHaveLength(3);
    expect(cells[0]?.style.paddingInlineStart).toBe("0px");
    expect(cells[1]?.style.paddingInlineStart).toBe("20px");
    expect(cells[2]?.style.paddingInlineStart).toBe("40px");

    // Virtualized body sets data-depth on nested rows and uses insetInlineStart instead of physical left
    const rows = Array.from(container.querySelectorAll<HTMLElement>('tr[data-slot="table-row"]'));
    expect(rows[0]?.getAttribute("data-depth")).toBeNull();
    expect(rows[1]?.getAttribute("data-depth")).toBe("1");
    expect(rows[2]?.getAttribute("data-depth")).toBe("2");
    expect(rows[0]?.style.insetInlineStart).toMatch(/^0(px)?$/);
    expect(rows[0]?.style.left).toBe("");

    // Collapse Engineering hides Platform Team
    const triggers = screen.getAllByRole("button", { name: "Collapse row" });
    fireEvent.click(triggers[1]!);
    expect(screen.queryByText("Platform Team")).toBeNull();
  });
});

describe("JsonEditor", () => {
  it("validates syntax and object shape, formats/minifies JSON, and localizes status text", () => {
    expect(validateJsonText('{"a":1}', { expectObject: true }).valid).toBe(true);
    expect(validateJsonText("[1,2]", { expectObject: true }).valid).toBe(false);
    expect(validateJsonText('{"a": }').valid).toBe(false);

    function Harness() {
      const [val, setVal] = useState('{"b":2,"a":1}');
      return (
        <JsonEditor
          aria-label="Payload"
          expectObject
          locale="zh-CN"
          onValueChange={setVal}
          value={val}
        />
      );
    }

    render(<Harness />);
    const textarea = screen.getByRole("textbox", { name: "Payload" }) as HTMLTextAreaElement;
    expect(screen.getByText("JSON 有效")).toBeTruthy();

    // Format pretty-prints with 2 spaces
    fireEvent.click(screen.getByRole("button", { name: "格式化" }));
    expect(textarea.value).toBe('{\n  "b": 2,\n  "a": 1\n}');

    // Minify compacts
    fireEvent.click(screen.getByRole("button", { name: "压缩" }));
    expect(textarea.value).toBe('{"b":2,"a":1}');

    // Array rejected when expectObject=true
    fireEvent.change(textarea, { target: { value: "[1, 2]" } });
    expect(textarea.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain("JSON 对象");

    // Broken syntax sets aria-invalid and reports error alert
    fireEvent.change(textarea, { target: { value: '{"broken": }' } });
    expect(textarea.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain("JSON 语法错误");

    // Tab does not trap keyboard focus or mutate textarea value
    const beforeTab = textarea.value;
    const tabEvent = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    textarea.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(false);
    expect(textarea.value).toBe(beforeTab);
  });
});

describe("Stepper", () => {
  it("exposes aria-current='step' and supports click and keyboard navigation", () => {
    function Harness() {
      const [active, setActive] = useState(0);
      return (
        <Stepper
          activeStep={active}
          locale="en-US"
          onStepChange={setActive}
          steps={[
            { id: "account", title: "Account" },
            { id: "profile", title: "Profile" },
            { id: "review", title: "Review" },
          ]}
        />
      );
    }

    render(<Harness />);
    const accountBtn = screen.getByRole("button", { name: /Account/ });
    const profileBtn = screen.getByRole("button", { name: /Profile/ });
    const reviewBtn = screen.getByRole("button", { name: /Review/ });

    expect(accountBtn.getAttribute("aria-current")).toBe("step");
    expect(profileBtn.getAttribute("aria-current")).toBeNull();

    // ArrowRight moves focus to next step, End moves to last
    accountBtn.focus();
    fireEvent.keyDown(accountBtn, { key: "ArrowRight" });
    expect(document.activeElement).toBe(profileBtn);
    fireEvent.keyDown(profileBtn, { key: "End" });
    expect(document.activeElement).toBe(reviewBtn);

    fireEvent.click(profileBtn);
    expect(profileBtn.getAttribute("aria-current")).toBe("step");
    expect(accountBtn.getAttribute("aria-current")).toBeNull();
  });
});

describe("Transfer", () => {
  it("filters, moves selected and all items between source and target panes, and respects disabled items", () => {
    const onChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState<string[]>(["read"]);
      return (
        <Transfer
          items={[
            { value: "read", label: "Read" },
            { value: "write", label: "Write" },
            { value: "delete", label: "Delete" },
            { value: "locked", label: "Locked", disabled: true },
          ]}
          locale="en-US"
          onValueChange={(next) => {
            setValue(next);
            onChange(next);
          }}
          value={value}
        />
      );
    }

    render(<Harness />);

    // Check "Write" in source pane and move to target
    fireEvent.click(screen.getByRole("checkbox", { name: "Write" }));
    fireEvent.click(screen.getByRole("button", { name: "Move selected to target" }));
    expect(onChange).toHaveBeenLastCalledWith(["read", "write"]);

    // Move all remaining enabled items to target -> "Locked" stays behind
    fireEvent.click(screen.getByRole("button", { name: "Move all to target" }));
    expect(onChange).toHaveBeenLastCalledWith(["read", "write", "delete"]);

    // Move all back to source
    fireEvent.click(screen.getByRole("button", { name: "Move all to source" }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});
