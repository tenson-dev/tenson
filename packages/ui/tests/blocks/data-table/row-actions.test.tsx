// @vitest-environment happy-dom
import { DataTableRowActions } from "@tenson/ui/blocks/data-table";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("keeps menu icons out of inline actions and selects the named action on its own row", async () => {
  const user = userEvent.setup();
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

  const { rerender } = render(renderActions(1));
  const inline = screen.getByRole("button", { name: "Publish" });
  expect(inline.textContent).toBe("Publish");
  expect(inline.querySelector("svg")).toBeNull();

  rerender(renderActions(0));
  const trigger = screen.getByRole("button", { name: "Row actions" });
  await user.click(trigger);
  const items = screen.getAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual(["Publish", "Delete"]);
  for (const item of items) {
    expect(item.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  }
  await user.click(screen.getByRole("menuitem", { name: "Publish" }));
  expect(publish).toHaveBeenCalledExactlyOnceWith(row);
  expect(remove).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});
