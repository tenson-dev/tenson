// @vitest-environment happy-dom
import { DataTable, type DataTableViewState } from "@workspace/ui/blocks/data-table";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("DataTable view commits", () => {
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

  function width() {
    return container
      .querySelector<HTMLElement>('[data-slot="data-table-content"]')!
      .style.getPropertyValue("--data-table-column-name-width");
  }

  it.each(["onChange", "onEnd"] as const)(
    "commits only the final bounded width when a drag ends in %s mode",
    async (columnResizeMode) => {
      const commit = vi.fn();
      await act(async () => {
        root.render(
          <DataTable
            columns={[{ accessorKey: "name", header: "Name", minSize: 64, maxSize: 240 }]}
            columnResizeMode={columnResizeMode}
            data={[{ name: "Ada" }]}
            enableColumnResizing
            locale="en"
            onViewStateCommit={commit}
          />,
        );
      });
      const handle = container.querySelector('[aria-label="Resize Name column"]')!;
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
    await act(async () =>
      root.render(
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
      ),
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
    );
    const email = document.querySelector<HTMLLabelElement>('label[title="Email"]')!;
    await act(async () => {
      document.getElementById(email.htmlFor)!.click();
    });
    expect(change).toHaveBeenLastCalledWith({ ...viewState, columnVisibility: { email: false } });

    const compact = Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]')).find(
      (element) => element.textContent === "Compact",
    )!;
    await act(async () => compact.click());

    expect(change).toHaveBeenCalledTimes(2);
    expect(change).toHaveBeenLastCalledWith({ ...viewState, density: "compact" });
  });

  it("bounds numerical width changes in the view settings with the same column limits", async () => {
    const commit = vi.fn();
    await act(async () => {
      root.render(
        <DataTable
          columns={[{ accessorKey: "name", header: "Name", minSize: 64, maxSize: 240 }]}
          data={[{ name: "Ada" }]}
          enableColumnResizing
          locale="en"
          onViewStateCommit={commit}
          showViewOptions
        />,
      );
    });

    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click(),
    );
    const field = document.querySelector<HTMLInputElement>(
      'input[aria-label="Resize Name column"]',
    )!;
    expect(field).not.toBeNull();
    await act(async () => {
      field.focus();
      // Bypass React's value tracker so the event represents a browser edit.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "500");
      field.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: "500" }));
    });
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    });

    expect(width()).toBe("240");
    expect(commit).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledWith({
      type: "change",
      state: expect.objectContaining({ columnSizing: { name: 240 } }),
    });
  });
});
