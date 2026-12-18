// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { createRef } from "react";
import { afterEach, expect, it } from "vitest";

afterEach(cleanup);

it("scrolls only the Sheet body and preserves the form's field lookup", () => {
  const body = createRef<HTMLDivElement>();
  render(
    <Sheet open>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Settings</SheetTitle>
        </SheetHeader>
        <SheetBody ref={body}>
          <input aria-label="Name" aria-invalid="true" />
        </SheetBody>
        <SheetFooter>
          <button type="button">Save</button>
        </SheetFooter>
      </SheetContent>
    </Sheet>,
  );

  const dialog = screen.getByRole("dialog", { name: "Settings" });
  const viewport = dialog.querySelector('[data-slot="scroll-area-viewport"]');
  expect(viewport?.contains(body.current)).toBe(true);
  expect(body.current?.querySelector('[aria-invalid="true"]')).toBe(screen.getByLabelText("Name"));
  expect(viewport?.contains(screen.getByText("Settings"))).toBe(false);
  expect(viewport?.contains(screen.getByText("Save"))).toBe(false);
});
