// @vitest-environment happy-dom
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

import { formValidation, useAdminForm } from "@/components/form/admin-form";
import {
  UnsavedChangesProvider,
  useConfirmLeave,
  useUnsavedChanges,
} from "@/components/form/unsaved-changes";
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

function LeaveProbe({ dirty }: { dirty: boolean }) {
  const [left, setLeft] = useState(false);
  const confirmLeave = useConfirmLeave();
  useUnsavedChanges(() => dirty);
  return (
    <div>
      <span>{left ? "left" : "staying"}</span>
      <button
        type="button"
        onClick={() => {
          void confirmLeave().then((ok) => {
            if (ok) setLeft(true);
          });
        }}
      >
        Leave
      </button>
      <Link to="/account">Go next</Link>
    </div>
  );
}

function renderWithRouter(dirty: boolean) {
  const rootRoute = createRootRoute({
    component: () => (
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <UnsavedChangesProvider>
          <Outlet />
        </UnsavedChangesProvider>
      </IntlProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <LeaveProbe dirty={dirty} />,
  });
  const nextRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/account",
    component: () => <span>Next page</span>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, nextRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

afterEach(() => {
  cleanup();
});

it("keeps rejected dialog edits via ConfirmDialog and closes without a prompt after restoring the baseline", async () => {
  render(
    <IntlProvider locale="en-US" messages={en} timeZone="UTC">
      <EditDialog />
    </IntlProvider>,
  );
  const field = screen.getByRole("textbox", { name: "Label" });
  fireEvent.input(field, { target: { value: "Unsaved" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  const alertDialog = await screen.findByRole("alertdialog");
  expect(alertDialog.textContent).toContain("Discard unsaved changes?");
  expect(alertDialog.textContent).toContain("Discard your unsaved changes and leave?");
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.getByRole("dialog", { name: "Edit" })).not.toBeNull();
  expect((field as HTMLInputElement).value).toBe("Unsaved");

  fireEvent.input(field, { target: { value: "Original" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit" })).toBeNull());
});

it("closes a dirty dialog when ConfirmDialog discard is confirmed", async () => {
  render(
    <IntlProvider locale="en-US" messages={en} timeZone="UTC">
      <EditDialog />
    </IntlProvider>,
  );
  const field = screen.getByRole("textbox", { name: "Label" });
  fireEvent.input(field, { target: { value: "Unsaved" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  await screen.findByRole("alertdialog");
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit" })).toBeNull());
});

it("blocks and resolves useConfirmLeave and router navigation via ConfirmDialog", async () => {
  renderWithRouter(true);
  await screen.findByText("staying");

  fireEvent.click(screen.getByRole("button", { name: "Leave" }));
  await screen.findByRole("alertdialog");
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.getByText("staying")).not.toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Leave" }));
  await screen.findByRole("alertdialog");
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
  await waitFor(() => expect(screen.getByText("left")).not.toBeNull());

  fireEvent.click(screen.getByRole("link", { name: "Go next" }));
  await screen.findByRole("alertdialog");
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.queryByText("Next page")).toBeNull();

  fireEvent.click(screen.getByRole("link", { name: "Go next" }));
  await screen.findByRole("alertdialog");
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
  await waitFor(() => expect(screen.getByText("Next page")).not.toBeNull());
});
