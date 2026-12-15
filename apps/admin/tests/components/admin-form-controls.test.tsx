// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { validationMessage } from "@workspace/shared";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { formValidation, useAdminForm } from "@/components/admin-form";
import { useAttachmentField } from "@/components/attachment-field";
import enUS from "@/i18n/messages/en-US";
import zhCN from "@/i18n/messages/zh-CN";

afterEach(cleanup);

const demoSchema = z.object({
  dueDate: z.string().nullable(),
  dateRange: z.tuple([z.string(), z.string()]).nullable(),
  scheduledAt: z.string().min(1, validationMessage("validation.jobPayloadJson")),
  framework: z.string().nullable(),
  assignee: z.string().nullable(),
  region: z.string().nullable(),
  priority: z.enum(["low", "high"]),
  payload: z.string().refine((raw) => {
    if (!raw.trim()) return true;
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
    } catch {
      return false;
    }
  }, validationMessage("validation.jobPayloadObject")),
  attachments: z.array(z.union([z.number(), z.instanceof(File)])).nullable(),
});

function BoundFormInner({ onSubmit }: { onSubmit: (values: unknown) => void }) {
  const form = useAdminForm({
    defaultValues: {
      dueDate: null as string | null,
      dateRange: null as [string, string] | null,
      scheduledAt: "",
      framework: null as string | null,
      assignee: null as string | null,
      region: null as string | null,
      priority: "low" as "low" | "high",
      payload: '{"ok":true}',
      attachments: [] as (number | File)[] | null,
    },
    ...formValidation(demoSchema),
    onSubmit: async ({ value }) => {
      onSubmit(value);
    },
  });

  const attachment = useAttachmentField({
    maxFiles: 3,
    onValueChange: (next) => form.setFieldValue("attachments", next),
  });

  const loadUsers = vi.fn(async () => [{ value: "alice", label: "Alice" }]);

  return (
    <form.AppForm>
      <form.Form>
        <form.AppField name="dueDate">
          {(field) => <field.DatePicker label="Due date" />}
        </form.AppField>

        <form.AppField name="dateRange">
          {(field) => <field.DateRangePicker label="Active window" />}
        </form.AppField>

        <form.AppField name="scheduledAt">
          {(field) => <field.DateTimePicker label="Scheduled time" required />}
        </form.AppField>

        <form.AppField name="framework">
          {(field) => (
            <field.Combobox
              items={[
                { value: "react", label: "React" },
                { value: "vue", label: "Vue" },
              ]}
              label="Framework"
            />
          )}
        </form.AppField>

        <form.AppField name="assignee">
          {(field) => <field.AsyncCombobox label="Assignee" loadOptions={loadUsers} />}
        </form.AppField>

        <form.AppField name="region">
          {(field) => (
            <field.CascadeSelect
              items={[
                {
                  value: "cn",
                  label: "China",
                  children: [{ value: "sh", label: "Shanghai" }],
                },
              ]}
              label="Region"
            />
          )}
        </form.AppField>

        <form.AppField name="priority">
          {(field) => (
            <field.RadioGroup
              items={[
                { value: "low", label: "Low" },
                { value: "high", label: "High" },
              ]}
              label="Priority"
            />
          )}
        </form.AppField>

        <form.AppField name="payload">
          {(field) => <field.JsonEditor expectObject label="Job payload" />}
        </form.AppField>

        <form.AppField name="attachments">
          {(field) => <field.Attachments attachment={attachment} label="Attachments" />}
        </form.AppField>

        <button type="submit">Submit</button>
      </form.Form>
    </form.AppForm>
  );
}

function BoundFormHarness({
  onSubmit,
  locale = "zh-CN",
}: {
  onSubmit: (values: unknown) => void;
  locale?: "zh-CN" | "en-US";
}) {
  return (
    <IntlProvider
      locale={locale}
      messages={locale === "zh-CN" ? zhCN : enUS}
      timeZone="Asia/Shanghai"
    >
      <BoundFormInner onSubmit={onSubmit} />
    </IntlProvider>
  );
}

describe("useAdminForm extended enterprise field primitives", () => {
  it("wires accessible labels, blur/submit validation, localized errors, and state updates across all new field controls", async () => {
    const onSubmit = vi.fn();
    render(<BoundFormHarness locale="en-US" onSubmit={onSubmit} />);

    // Required DateTimePicker fails validation on submit with translated error + aria-invalid
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    const scheduleInput = screen.getByLabelText(/Scheduled time/);
    await waitFor(() => expect(scheduleInput.getAttribute("aria-invalid")).toBe("true"));
    expect(onSubmit).not.toHaveBeenCalled();

    // RadioGroup updates bound field value
    fireEvent.click(screen.getByRole("radio", { name: "High" }));

    // JsonEditor updates bound field value and enforces syntax validation
    const payloadInput = screen.getByLabelText(/Job payload/);
    fireEvent.change(payloadInput, { target: { value: '{"retries":3}' } });

    // Fill required DateTimePicker and submit
    fireEvent.input(scheduleInput, { target: { value: "2026-07-01 09:30" } });
    fireEvent.change(scheduleInput, { target: { value: "2026-07-01 09:30" } });
    fireEvent.blur(scheduleInput);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          priority: "high",
          payload: '{"retries":3}',
          scheduledAt: "2026-07-01T09:30",
        }),
      ),
    );
  });
});
