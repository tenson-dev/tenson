// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { FormDialog } from "@/components/form/form-dialog";

afterEach(cleanup);

it("keeps the title and submit action outside the scrollable fields", () => {
  const onSubmit = vi.fn();
  render(
    <FormDialog open onOpenChange={vi.fn()} onSubmit={onSubmit} title="Edit" submitLabel="Save">
      <input aria-label="Name" />
    </FormDialog>,
  );

  const dialog = screen.getByRole("dialog", { name: "Edit" });
  const viewport = dialog.querySelector('[data-slot="scroll-area-viewport"]');
  const save = screen.getByRole("button", { name: "Save" });
  expect(viewport?.contains(screen.getByLabelText("Name"))).toBe(true);
  expect(viewport?.contains(screen.getByText("Edit"))).toBe(false);
  expect(viewport?.contains(save)).toBe(false);
  fireEvent.click(save);
  expect(onSubmit).toHaveBeenCalledOnce();
});
