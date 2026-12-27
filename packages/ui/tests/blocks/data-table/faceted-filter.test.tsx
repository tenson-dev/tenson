// @vitest-environment happy-dom
import {
  type ColumnFiltersState,
  DataTable,
  DataTableContent,
  DataTableFacetedFilter,
  type DataTableFacetedFilterOption,
  DataTableToolbar,
} from "@tenson/ui/blocks/data-table";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

afterEach(cleanup);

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
  function filtersJson() {
    return JSON.parse(screen.getByTestId("filters").textContent) as ColumnFiltersState;
  }

  function triggerButton() {
    return screen.getByRole("button", { name: /Scheduled jobs/u });
  }

  it.each([false, true])(
    "counts and filters numeric IDs with a single facet (searchable=%s)",
    async (searchable) => {
      const options = SAMPLE_ROWS.map(({ jobId, jobName }) => ({
        label: jobName,
        value: String(jobId),
      }));
      render(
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
      const visibleNames = () =>
        Array.from(screen.getAllByRole("row").slice(1), (row) => row.lastElementChild?.textContent);
      expect(visibleNames()).toEqual(["Health Check", "Session Cleanup", "Invoice Sync"]);
      await userEvent.click(triggerButton());
      const role = searchable ? "option" : "menuitemradio";
      const item = screen.getByRole(role, { name: /Session Cleanup/u });
      expect.soft(item.textContent).toMatch(/Session Cleanup\s*1$/);
      await userEvent.click(item);
      expect(visibleNames()).toEqual(["Session Cleanup"]);

      await userEvent.click(triggerButton());
      const clear = screen.getByRole(searchable ? "button" : "menuitem", {
        name: /Clear filters/u,
      });
      await userEvent.click(clear);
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

    render(
      <FacetedFilterHarness initialFilters={[{ id: "jobId", value: "2" }]} options={options} />,
    );

    expect(triggerButton().getAttribute("aria-haspopup")).toBe("menu");
    expect(triggerButton().textContent).toContain("Scheduled jobs");
    expect(triggerButton().textContent).toContain("Session Cleanup");
    expect(triggerButton().textContent).not.toContain("(system)");

    await userEvent.click(triggerButton());

    const groups = screen.getAllByRole("group");
    expect(groups.length).toBeGreaterThanOrEqual(3);
    expect(document.body.textContent).toContain("system");
    expect(document.body.textContent).toContain("billing");

    const invoiceItem = screen.getByRole("menuitemradio", { name: /Invoice Sync/u });

    await userEvent.click(invoiceItem);

    expect(filtersJson()).toEqual([{ id: "jobId", value: "3" }]);
    expect(triggerButton().textContent).toContain("Invoice Sync");

    await userEvent.click(triggerButton());

    const clearItem = screen.getByRole("menuitem", { name: /Clear filters/u });
    await userEvent.click(clearItem);

    expect(filtersJson()).toEqual([]);
  });

  it("switches to a searchable grouped command popover when options reach the threshold", async () => {
    const options: DataTableFacetedFilterOption[] = Array.from({ length: 10 }, (_, index) => ({
      value: String(index + 1),
      label: `Job ${index + 1}`,
      group: index < 5 ? "system" : "billing",
    }));

    render(<FacetedFilterHarness options={options} />);

    expect(triggerButton().getAttribute("aria-haspopup")).toBe("dialog");

    await userEvent.click(triggerButton());

    const input = screen.getByRole("combobox");

    const emptyNode = document.querySelector<HTMLElement>('[data-slot="command-empty"]')!;
    expect(emptyNode.className).toContain("empty:p-0");
    expect(emptyNode.textContent).toBe("");
    expect(emptyNode.hasAttribute("data-empty")).toBe(false);

    fireEvent.input(input, { target: { value: "non-existent-job" } });
    expect(emptyNode.hasAttribute("data-empty")).toBe(true);
    expect(emptyNode.textContent).toContain("No results found");

    fireEvent.input(input, { target: { value: "Job 8" } });

    const visibleItems = screen.getAllByRole("option");
    expect(visibleItems).toHaveLength(1);
    expect(visibleItems[0]?.textContent).toContain("Job 8");

    await userEvent.click(visibleItems[0]!);

    expect(filtersJson()).toEqual([{ id: "jobId", value: "8" }]);
    expect(triggerButton().textContent).toContain("Job 8");

    await userEvent.click(triggerButton());

    const clearButton = screen.getByRole("button", { name: /Clear filters/u });
    await userEvent.click(clearButton);

    expect(filtersJson()).toEqual([]);
  });

  it("supports multiple selection in searchable mode without closing on select", async () => {
    const options: DataTableFacetedFilterOption[] = [
      { value: "1", label: "Health Check", group: "system" },
      { value: "2", label: "Session Cleanup", group: "system" },
      { value: "3", label: "Invoice Sync", group: "billing" },
    ];

    render(<FacetedFilterHarness options={options} searchable selectionMode="multiple" />);

    await userEvent.click(triggerButton());

    const items = screen.getAllByRole("option");
    await userEvent.click(items[0]!);
    await userEvent.click(items[2]!);

    expect(filtersJson()).toEqual([{ id: "jobId", value: ["1", "3"] }]);
    expect(triggerButton().textContent).toContain("2");
  });
});
