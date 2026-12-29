// @vitest-environment happy-dom
import { Button } from "@tenson/ui/components/button";
import { cleanup, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { IntlProvider } from "use-intl";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { formValidation, useAdminForm } from "@/components/form/admin-form";
import { loadAdminMessages } from "@/i18n/messages";

const agent = createAgent();
afterEach(cleanup);

it("submits text and multiline values entered by an agent through bound fields", async () => {
  const saved = vi.fn();
  function Form() {
    const form = useAdminForm({
      defaultValues: { name: "", notes: "" },
      onSubmit: ({ value }) => saved(value),
    });
    return (
      <form.AppForm>
        <form.Form>
          <form.AppField name="name">{(field) => <field.Text label="Name" />}</form.AppField>
          <form.AppField name="notes">{(field) => <field.Textarea label="Notes" />}</form.AppField>
          <Button type="submit">Save</Button>
        </form.Form>
      </form.AppForm>
    );
  }
  render(
    <IntlProvider locale="en-US" messages={await loadAdminMessages("en-US")}>
      <Form />
    </IntlProvider>,
  );
  expect(agent.snapshot().map((entry) => entry.label)).toEqual(
    expect.arrayContaining(["Name", "Notes", "Save"]),
  );
  const result = await agent.act({
    steps: [
      { ref: "Name", action: "setValue", args: ["Alpha"] },
      { ref: "Notes", action: "setValue", args: ["One\nTwo"] },
      { ref: "Save", action: "press" },
    ],
  });
  expect(result.ok, result.error?.message).toBe(true);
  expect(saved).toHaveBeenCalledWith({ name: "Alpha", notes: "One\nTwo" });
});

it("links the Department tree to its field label, instructions and validation error", async () => {
  function Form() {
    const form = useAdminForm({
      defaultValues: { department: null as number | null },
      ...formValidation(
        z.object({
          department: z
            .number()
            .nullable()
            .refine((id) => id !== null),
        }),
      ),
    });
    return (
      <form.AppForm>
        <form.Form>
          <form.AppField name="department">
            {(field) => (
              <field.Department
                label="Parent department"
                description="Select a parent"
                nodes={[{ id: 1, parentId: null, name: "Operations" }]}
                required
              />
            )}
          </form.AppField>
          <Button type="submit">Create</Button>
        </form.Form>
      </form.AppForm>
    );
  }
  render(
    <IntlProvider locale="en-US" messages={await loadAdminMessages("en-US")}>
      <Form />
    </IntlProvider>,
  );
  const result = await agent.act({ steps: [{ ref: "Create", action: "press" }] });
  expect(result.ok, result.error?.message).toBe(true);
  const tree = screen.getByRole("tree", {
    name: "Parent department",
    description: "Select a parent Invalid input",
  });
  expect(tree.getAttribute("aria-invalid")).toBe("true");
});
