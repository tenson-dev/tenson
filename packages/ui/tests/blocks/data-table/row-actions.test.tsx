// @vitest-environment happy-dom
import { createAgent } from "@ui-sdk/react/agent";
import { DataTableRowActions } from "@workspace/ui/blocks/data-table";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

it("keeps menu icons out of inline actions and selects the named action on its own row", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const agent = createAgent();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const row = { id: "notice-1" };
  const publish = vi.fn();
  const remove = vi.fn();
  const actions = [
    { label: "Publish", menuIcon: <svg aria-hidden />, onSelect: publish },
    { type: "separator" },
    { label: "Delete", menuIcon: <svg aria-hidden />, destructive: true, onSelect: remove },
  ] as const;
  const renderActions = (maxInline: number) => (
    <DataTableRowActions actions={actions} locale="en-US" maxInline={maxInline} row={row} />
  );

  try {
    await act(async () => root.render(renderActions(1)));
    const inline = container.querySelector("button:not([aria-haspopup])")!;
    expect(inline.textContent).toBe("Publish");
    expect(inline.querySelector("svg")).toBeNull();

    await act(async () => root.render(renderActions(0)));
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    await act(async () => trigger.click());
    const items = Array.from(document.querySelectorAll('[role="menuitem"]'));
    expect(items.map((item) => item.textContent)).toEqual(["Publish", "Delete"]);
    for (const item of items) {
      expect(item.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }
    const menu = agent.snapshot().find((entry) => entry.component === "menu");
    expect(menu?.label).toBe("Row actions");
    await act(async () => {
      const result = await agent.act({
        steps: [{ ref: menu!.ref, action: "press", args: ["Publish"] }],
      });
      expect(result.ok, result.error?.message).toBe(true);
    });
    expect(publish).toHaveBeenCalledExactlyOnceWith(row);
    expect(remove).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
