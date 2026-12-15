// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { formValidation, useAdminForm } from "@/components/admin-form";
import en from "@/i18n/messages/en-US";

function EditDialog() {
  const [open, setOpen] = useState(true);
  const form = useAdminForm({
    defaultValues: { label: "Original" },
    ...formValidation(z.object({ label: z.string().min(1) })),
    onSubmit: () => setOpen(false),
  });
  return (
    <form.AppForm>
      <form.Dialog open={open} onOpenChange={setOpen} title="Edit" submitLabel="Save">
        <form.AppField name="label">
          {(field) => <field.Text id="edit-label" label="Label" />}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps rejected dialog edits and closes without a prompt after restoring the baseline", () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  render(
    <IntlProvider locale="en-US" messages={en} timeZone="UTC">
      <EditDialog />
    </IntlProvider>,
  );
  const field = screen.getByRole("textbox", { name: "Label" });
  fireEvent.input(field, { target: { value: "Unsaved" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(confirm).toHaveBeenCalledExactlyOnceWith("Discard your unsaved changes and leave?");
  expect(screen.getByRole("dialog", { name: "Edit" })).not.toBeNull();
  expect((field as HTMLInputElement).value).toBe("Unsaved");

  fireEvent.input(field, { target: { value: "Original" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(confirm).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog", { name: "Edit" })).toBeNull();
});
