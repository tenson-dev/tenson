// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  DataTable,
  DataTableContent,
  DataTablePagination,
  DataTableToolbar,
  DataTableViewOptions,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { DateTimePicker } from "@tenson/ui/blocks/datetime-picker";
import { DeptTreeSelect, type DeptTreeNode } from "@tenson/ui/blocks/dept-tree-select";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);

describe("DataTable keyboard column resizing, Intl number formatting, and pagination Select items", () => {
  interface RowItem {
    id: string;
    name: string;
  }

  const columns: DataTableColumnDefList<RowItem> = [
    { accessorKey: "name", header: "Name", size: 160, minSize: 80, maxSize: 400 },
  ];

  it("allows keyboard focus and ArrowLeft/ArrowRight/Shift/Home resizing on column resize handles", () => {
    const onViewCommit = vi.fn();
    render(
      <DataTable
        columns={columns}
        data={[{ id: "1", name: "Alpha" }]}
        enableColumnResizing
        locale="en-US"
        onViewStateCommit={onViewCommit}
      >
        <DataTableContent />
      </DataTable>,
    );

    const handle = screen.getByRole("button", { name: "Resize Name column" });
    expect(handle.getAttribute("tabindex")).not.toBe("-1");

    handle.focus();
    expect(document.activeElement).toBe(handle);

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onViewCommit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({ columnSizing: { name: 176 } }),
      }),
    );

    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    expect(onViewCommit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({ columnSizing: { name: 144 } }),
      }),
    );

    fireEvent.keyDown(handle, { key: "Home" });
    expect(onViewCommit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({ columnSizing: {} }),
      }),
    );
  });

  it("aligns RTL keyboard and pointer drag directions on column resize handles", () => {
    const onViewCommit = vi.fn();
    render(
      <div dir="rtl" style={{ direction: "rtl" }}>
        <DataTable
          columns={columns}
          data={[{ id: "1", name: "Alpha" }]}
          enableColumnResizing
          locale="en-US"
          onViewStateCommit={onViewCommit}
        >
          <DataTableContent />
        </DataTable>
      </div>,
    );

    const handle = screen.getByRole("button", { name: "Resize Name column" });
    // In RTL, ArrowLeft widens the column
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(onViewCommit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({ columnSizing: { name: 176 } }),
      }),
    );

    // Dragging the same handle leftward in RTL also widens the column
    fireEvent.mouseDown(handle, { clientX: 200 });
    fireEvent.mouseMove(document, { clientX: 160 });
    fireEvent.mouseUp(document, { clientX: 160 });
    expect(onViewCommit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({ columnSizing: { name: 216 } }),
      }),
    );
  });

  it("formats pagination counts with Intl.NumberFormat(locale) and resolves page size Select value on SSR", () => {
    const enHtml = renderToStaticMarkup(
      <DataTable
        columns={columns}
        data={[{ id: "1", name: "Alpha" }]}
        enablePagination
        locale="en-US"
        manualPagination
        pageCount={125}
        pagination={{ pageIndex: 0, pageSize: 10 }}
        rowCount={1250}
      >
        <DataTableToolbar>
          <DataTableViewOptions />
        </DataTableToolbar>
        <DataTableContent />
        <DataTablePagination />
      </DataTable>,
    );

    expect(enHtml).toContain("Showing 1–1 of 1,250");
    // Page size Select has `items` so SSR renders the resolved label "10" inside SelectValue
    expect(enHtml).toMatch(/aria-label="Rows per page"[^>]*>.*10/);

    const deHtml = renderToStaticMarkup(
      <DataTable
        columns={columns}
        data={[{ id: "1", name: "Alpha" }]}
        enablePagination
        locale="de-DE"
        manualPagination
        pageCount={125}
        pagination={{ pageIndex: 0, pageSize: 10 }}
        rowCount={1250}
      >
        <DataTableContent />
        <DataTablePagination />
      </DataTable>,
    );

    expect(deHtml).toContain("1.250");
  });
});

describe("DeptTreeSelect WAI-ARIA tree semantics, keyboard navigation, and logical CSS", () => {
  const nodes: DeptTreeNode[] = [
    {
      id: 1,
      parentId: null,
      name: "HQ",
      children: [
        { id: 2, parentId: 1, name: "Engineering" },
        { id: 3, parentId: 1, name: "Operations" },
      ],
    },
    { id: 4, parentId: null, name: "Finance" },
  ];

  it("exposes role=tree/treeitem, aria-level, aria-expanded and supports Arrow/Home/End/Enter navigation", () => {
    const onChange = vi.fn();
    function Harness() {
      const [val, setVal] = useState<number | null>(null);
      return (
        <DeptTreeSelect
          locale="en-US"
          mode="single"
          nodes={nodes}
          onChange={(next) => {
            setVal(next);
            onChange(next);
          }}
          value={val}
        />
      );
    }

    const { container } = render(<Harness />);
    const tree = screen.getByRole("tree", { name: "Departments" });
    expect(tree).toBeTruthy();

    const items = screen.getAllByRole("treeitem");
    expect(items).toHaveLength(4);
    expect(items[0]?.getAttribute("aria-level")).toBe("1");
    expect(items[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(items[1]?.getAttribute("aria-level")).toBe("2");
    // Parent treeitem accessible name is bound to its own label, not concatenated with descendants
    expect(screen.getByRole("treeitem", { name: "HQ (#1)" })).toBe(items[0]);

    // Uses logical paddingInlineStart, never physical paddingLeft
    const html = container.innerHTML;
    expect(html).toContain("padding-inline-start");
    expect(html).not.toContain("padding-left");

    // Keyboard navigation: ArrowDown -> Engineering, Enter selects it
    items[0]!.focus();
    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith(2);

    // ArrowLeft from child moves focus to parent HQ; ArrowLeft again collapses HQ
    fireEvent.keyDown(items[1]!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: "ArrowLeft" });
    expect(items[0]?.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getAllByRole("treeitem")).toHaveLength(2);

    // End jumps to last visible node (Finance), Home jumps back to HQ
    fireEvent.keyDown(items[0]!, { key: "End" });
    expect(document.activeElement?.textContent).toContain("Finance");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(items[0]);

    // ArrowRight re-expands HQ
    fireEvent.keyDown(items[0]!, { key: "ArrowRight" });
    expect(items[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByRole("treeitem")).toHaveLength(4);
  });
});

describe("DateTimePicker locale, 12/24-hour clock, and timeZone formatting", () => {
  it("formats values and placeholders by locale and supports 12h/24h clock and timeZone", () => {
    const enHtml = renderToStaticMarkup(
      <DateTimePicker
        aria-label="Schedule"
        locale="en-US"
        timeZone="America/New_York"
        value="2026-06-15T14:30"
      />,
    );
    expect(enHtml).toMatch(/2:30\s*PM/i);
    expect(enHtml).not.toContain('placeholder="YYYY-MM-DD HH:mm"');

    const jaHtml = renderToStaticMarkup(
      <DateTimePicker
        aria-label="Schedule"
        locale="ja-JP"
        timeZone="Asia/Tokyo"
        value="2026-06-15T14:30"
      />,
    );
    expect(jaHtml).toContain("14:30");

    // Opening popover displays configured timeZone and localized hour options
    render(
      <DateTimePicker
        aria-label="Schedule"
        locale="en-US"
        timeZone="Asia/Tokyo"
        value="2026-06-15T14:30"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open date and time picker Schedule" }));
    expect(screen.getByText("Asia/Tokyo")).toBeTruthy();
    expect(screen.getByText(/^2\s*PM$/i)).toBeTruthy();
  });

  it("preserves 4-digit year and parses edited localized 12h/24h values across en-US, ja-JP, and zh-CN", () => {
    for (const { locale, hourCycle } of [
      { locale: "en-US", hourCycle: "h12" as const },
      { locale: "ja-JP", hourCycle: "h12" as const },
      { locale: "zh-CN", hourCycle: "h12" as const },
      { locale: "ja-JP", hourCycle: "h23" as const },
    ]) {
      const onChange = vi.fn();
      const { unmount } = render(
        <DateTimePicker
          aria-label="Historical time"
          hourCycle={hourCycle}
          locale={locale}
          onValueChange={onChange}
          value="1999-06-15T14:30"
        />,
      );
      const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Historical time" });
      expect(input.value).toContain("1999");

      const edited = input.value.replace(":30", ":31");
      fireEvent.focus(input);
      fireEvent.input(input, { target: { value: edited } });
      fireEvent.change(input, { target: { value: edited } });
      expect(onChange).toHaveBeenLastCalledWith("1999-06-15T14:31");
      unmount();
    }
  });
});

describe("RTL logical CSS invariants", () => {
  it("uses logical float: inline-start for RichTextEditor placeholder instead of physical float: left", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../../src/styles/globals.css"), "utf8");
    expect(css).toContain("float: inline-start;");
    expect(css).not.toMatch(/float:\s*left/);
  });
});
