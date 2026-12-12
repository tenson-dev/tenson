// @vitest-environment happy-dom
import {
  type ColumnFiltersState,
  DataTable,
  DataTableContent,
  DataTableFacetedFilter,
  type DataTableFacetedFilterOption,
  DataTableToolbar,
} from "@workspace/ui/blocks/data-table";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface JobRow {
  jobId: number;
  jobName: string;
}

const SAMPLE_ROWS: JobRow[] = [
  { jobId: 1, jobName: "Health Check" },
  { jobId: 2, jobName: "Session Cleanup" },
  { jobId: 3, jobName: "Invoice Sync" },
];

function FacetedFilterHarness({
  initialFilters = [],
  options,
  searchable,
  selectionMode = "single",
}: {
  initialFilters?: ColumnFiltersState;
  options: readonly DataTableFacetedFilterOption[];
  searchable?: boolean;
  selectionMode?: "single" | "multiple";
}) {
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>(initialFilters);

  return (
    <>
      <output data-testid="filters">{JSON.stringify(columnFilters)}</output>
      <DataTable
        columnFilters={columnFilters}
        columns={[{ id: "jobId", accessorKey: "jobName", header: "Scheduled jobs" }]}
        data={SAMPLE_ROWS}
        locale="en"
        manualFiltering
        onColumnFiltersChange={setColumnFilters}
      >
        <DataTableToolbar>
          <DataTableFacetedFilter
            columnId="jobId"
            options={options}
            searchable={searchable}
            selectionMode={selectionMode}
            showCounts={false}
            title="Scheduled jobs"
          />
        </DataTableToolbar>
        <DataTableContent />
      </DataTable>
    </>
  );
}

describe("<DataTableFacetedFilter/> grouping and search", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function filtersJson() {
    return JSON.parse(
      container.querySelector('[data-testid="filters"]')!.textContent ?? "[]",
    ) as ColumnFiltersState;
  }

  function triggerButton() {
    return container.querySelector<HTMLButtonElement>("button[aria-haspopup]")!;
  }

  it.each([false, true])(
    "counts and filters numeric IDs with a single facet (searchable=%s)",
    async (searchable) => {
      const options = SAMPLE_ROWS.map(({ jobId, jobName }) => ({
        label: jobName,
        value: String(jobId),
      }));
      await act(async () => {
        root.render(
          <DataTable
            columns={[
              { accessorKey: "jobId", header: "ID", filterFn: "inArray" },
              { accessorKey: "jobName", header: "Name" },
            ]}
            data={SAMPLE_ROWS}
            locale="en"
            toolbar={
              <DataTableFacetedFilter
                columnId="jobId"
                options={options}
                searchable={searchable}
                selectionMode="single"
                title="Scheduled jobs"
              />
            }
          />,
        );
      });
      const visibleNames = () =>
        Array.from(
          container.querySelectorAll("tbody tr"),
          (row) => row.lastElementChild?.textContent,
        );
      expect(visibleNames()).toEqual(["Health Check", "Session Cleanup", "Invoice Sync"]);
      await act(async () => triggerButton().click());
      const role = searchable ? "option" : "menuitemradio";
      const item = Array.from(document.querySelectorAll<HTMLElement>(`[role="${role}"]`)).find(
        (option) => option.textContent?.includes("Session Cleanup"),
      )!;
      expect.soft(item.textContent).toMatch(/Session Cleanup\s*1$/);
      await act(async () => item.click());
      expect(visibleNames()).toEqual(["Session Cleanup"]);

      await act(async () => triggerButton().click());
      const clear = Array.from(
        document.querySelectorAll<HTMLElement>('button, [role="menuitem"]'),
      ).find((option) => option.textContent?.includes("Clear filters"))!;
      await act(async () => clear.click());
      expect(visibleNames()).toEqual(["Health Check", "Session Cleanup", "Invoice Sync"]);
    },
  );

  it("renders grouped options in DropdownMenu, displays label for ID key, and clears selection", async () => {
    const options: DataTableFacetedFilterOption[] = [
      { value: "1", label: "Health Check", group: "system" },
      { value: "3", label: "Invoice Sync", group: "billing" },
      { value: "2", label: "Session Cleanup", group: "system" },
      { value: "99", label: "Job #99" },
    ];

    await act(async () => {
      root.render(
        <FacetedFilterHarness initialFilters={[{ id: "jobId", value: "2" }]} options={options} />,
      );
    });

    expect(triggerButton().getAttribute("aria-haspopup")).toBe("menu");
    expect(triggerButton().textContent).toContain("Scheduled jobs");
    expect(triggerButton().textContent).toContain("Session Cleanup");
    expect(triggerButton().textContent).not.toContain("(system)");

    await act(async () => {
      triggerButton().click();
    });

    const groups = Array.from(document.querySelectorAll<HTMLElement>('[role="group"]'));
    expect(groups.length).toBeGreaterThanOrEqual(3);
    expect(document.body.textContent).toContain("system");
    expect(document.body.textContent).toContain("billing");

    const invoiceItem = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ).find((item) => item.textContent?.includes("Invoice Sync"))!;
    expect(invoiceItem).toBeDefined();

    await act(async () => {
      invoiceItem.click();
    });

    expect(filtersJson()).toEqual([{ id: "jobId", value: "3" }]);
    expect(triggerButton().textContent).toContain("Invoice Sync");

    await act(async () => {
      triggerButton().click();
    });

    const clearItem = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent?.includes("Clear filters"),
    )!;
    await act(async () => {
      clearItem.click();
    });

    expect(filtersJson()).toEqual([]);
  });

  it("switches to a searchable grouped command popover when options reach the threshold", async () => {
    const options: DataTableFacetedFilterOption[] = Array.from({ length: 10 }, (_, index) => ({
      value: String(index + 1),
      label: `Job ${index + 1}`,
      group: index < 5 ? "system" : "billing",
    }));

    await act(async () => {
      root.render(<FacetedFilterHarness options={options} />);
    });

    expect(triggerButton().getAttribute("aria-haspopup")).toBe("dialog");

    await act(async () => {
      triggerButton().click();
    });

    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(input).toBeTruthy();

    const emptyNode = document.querySelector<HTMLElement>('[data-slot="command-empty"]')!;
    expect(emptyNode.className).toContain("empty:p-0");
    expect(emptyNode.textContent).toBe("");
    expect(emptyNode.hasAttribute("data-empty")).toBe(false);

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "non-existent-job",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(emptyNode.hasAttribute("data-empty")).toBe(true);
    expect(emptyNode.textContent).toContain("No results found");

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "Job 8",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const visibleItems = Array.from(
      document.querySelectorAll<HTMLElement>('[role="option"]'),
    ).filter((item) => !item.hidden);
    expect(visibleItems).toHaveLength(1);
    expect(visibleItems[0]?.textContent).toContain("Job 8");

    await act(async () => {
      visibleItems[0]!.click();
    });

    expect(filtersJson()).toEqual([{ id: "jobId", value: "8" }]);
    expect(triggerButton().textContent).toContain("Job 8");

    await act(async () => {
      triggerButton().click();
    });

    const clearButton = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.includes("Clear filters"),
    )!;
    await act(async () => {
      clearButton.click();
    });

    expect(filtersJson()).toEqual([]);
  });

  it("supports multiple selection in searchable mode without closing on select", async () => {
    const options: DataTableFacetedFilterOption[] = [
      { value: "1", label: "Health Check", group: "system" },
      { value: "2", label: "Session Cleanup", group: "system" },
      { value: "3", label: "Invoice Sync", group: "billing" },
    ];

    await act(async () => {
      root.render(<FacetedFilterHarness options={options} searchable selectionMode="multiple" />);
    });

    await act(async () => {
      triggerButton().click();
    });

    const items = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    await act(async () => {
      items[0]!.click();
    });
    await act(async () => {
      items[2]!.click();
    });

    expect(filtersJson()).toEqual([{ id: "jobId", value: ["1", "3"] }]);
    expect(triggerButton().textContent).toContain("2");
  });
});
