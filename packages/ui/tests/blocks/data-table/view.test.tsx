// @vitest-environment happy-dom
import { DataTable, type DataTableViewState } from "@tenson/ui/blocks/data-table";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);

describe("DataTable view commits", () => {
  function width() {
    return document
      .querySelector<HTMLElement>('[data-slot="data-table-content"]')!
      .style.getPropertyValue("--data-table-column-name-width");
  }

  it.each(["onChange", "onEnd"] as const)(
    "commits only the final bounded width when a drag ends in %s mode",
    async (columnResizeMode) => {
      const commit = vi.fn();
      render(
        <DataTable
          columns={[{ accessorKey: "name", header: "Name", minSize: 64, maxSize: 240 }]}
          columnResizeMode={columnResizeMode}
          data={[{ name: "Ada" }]}
          enableColumnResizing
          locale="en"
          onViewStateCommit={commit}
        />,
      );
      const handle = screen.getByLabelText("Resize Name column");
      await act(async () => {
        handle.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 200 }));
        document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 0 }));
      });

      expect(width()).toBe(columnResizeMode === "onChange" ? "64" : "150");
      expect(commit).not.toHaveBeenCalled();

      await act(async () => {
        document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 0 }));
      });

      expect(width()).toBe("64");
      expect(commit.mock.calls).toEqual([
        [
          {
            type: "change",
            state: {
              columnOrder: ["name"],
              columnSizing: { name: 64 },
              columnVisibility: {},
              density: "default",
            },
          },
        ],
      ]);
    },
  );

  it("starts a new controlled view change from the view the parent accepted", async () => {
    const change = vi.fn<(state: DataTableViewState) => void>();
    const viewState: DataTableViewState = {
      columnOrder: ["name", "email"],
      columnSizing: {},
      columnVisibility: {},
      density: "default",
    };
    render(
      <DataTable
        columns={[
          { accessorKey: "name", header: "Name" },
          { accessorKey: "email", header: "Email" },
        ]}
        data={[{ name: "Ada", email: "ada@example.test" }]}
        locale="en"
        viewState={viewState}
        onViewStateChange={change}
        showViewOptions
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "View settings" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Email" }));
    expect(change).toHaveBeenLastCalledWith({ ...viewState, columnVisibility: { email: false } });

    await userEvent.click(screen.getByRole("radio", { name: "Compact" }));

    expect(change).toHaveBeenCalledTimes(2);
    expect(change).toHaveBeenLastCalledWith({ ...viewState, density: "compact" });
  });

  it("bounds numerical width changes in the view settings with the same column limits", async () => {
    const commit = vi.fn();
    render(
      <DataTable
        columns={[{ accessorKey: "name", header: "Name", minSize: 64, maxSize: 240 }]}
        data={[{ name: "Ada" }]}
        enableColumnResizing
        locale="en"
        onViewStateCommit={commit}
        showViewOptions
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "View settings" }));
    const field = screen.getByLabelText<HTMLInputElement>("Resize Name column", {
      selector: "input",
    });
    await act(async () => {
      field.focus();
    });
    fireEvent.input(field, { target: { value: "500" }, composed: true, data: "500" });
    fireEvent.keyDown(field, { key: "Enter" });

    expect(width()).toBe("240");
    expect(commit).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledWith({
      type: "change",
      state: expect.objectContaining({ columnSizing: { name: 240 } }),
    });
  });
});
