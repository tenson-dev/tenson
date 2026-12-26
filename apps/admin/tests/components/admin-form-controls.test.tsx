// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS, validationMessage } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { useAttachmentField } from "@/components/attachments/attachment-field";
import { formValidation, useAdminForm } from "@/components/form/admin-form";
import enUS from "@/i18n/messages/en-US";
import zhCN from "@/i18n/messages/zh-CN";
import { AuthzProvider } from "@/lib/auth/authz";

afterEach(cleanup);

const demoSchema = z.object({
  dueDate: z
    .string()
    .nullable()
    .refine(Boolean, validationMessage("validation.scaffoldFieldRequired")),
  dateRange: z
    .tuple([z.string(), z.string()])
    .nullable()
    .refine(Boolean, validationMessage("validation.scaffoldFieldRequired")),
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
  attachments: z
    .array(z.union([z.number(), z.instanceof(File)]))
    .min(1, validationMessage("validation.scaffoldFieldRequired"))
    .nullable()
    .refine(
      (value) => value !== null && value.length > 0,
      validationMessage("validation.scaffoldFieldRequired"),
    ),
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

  // Intentionally omit onValueChange so field.Attachments itself must sync form state and reset.
  const attachment = useAttachmentField({
    maxFiles: 3,
  });

  const loadUsers = vi.fn(async () => [{ value: "alice", label: "Alice" }]);

  return (
    <form.AppForm>
      <form.Form>
        <form.AppField name="dueDate">
          {(field) => <field.DatePicker description="Deadline for review" label="Due date" />}
        </form.AppField>

        <form.AppField name="dateRange">
          {(field) => (
            <field.DateRangePicker description="Effective date window" label="Active window" />
          )}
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
          {(field) => (
            <field.Attachments
              attachment={attachment}
              description="Upload supporting report"
              label="Attachments"
            />
          )}
        </form.AppField>

        <button type="submit">Submit</button>
        <button onClick={() => form.reset()} type="button">
          Reset form
        </button>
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
    <QueryClientProvider client={new QueryClient()}>
      <AuthzProvider
        initialAuthz={{
          userId: "u1",
          deptId: 1,
          deptName: "HQ",
          deptPath: "1",
          roleCodes: ["admin"],
          permissions: [PERMISSIONS.SYSTEM_FILE_UPLOAD],
          dataScopes: [],
          isSuperAdmin: true,
        }}
      >
        <IntlProvider
          locale={locale}
          messages={locale === "zh-CN" ? zhCN : enUS}
          timeZone="Asia/Shanghai"
        >
          <BoundFormInner onSubmit={onSubmit} />
        </IntlProvider>
      </AuthzProvider>
    </QueryClientProvider>
  );
}

describe("useAdminForm extended enterprise field primitives", () => {
  it("wires accessible names/descriptions/errors on DatePicker, DateRangePicker, and Attachments and syncs Attachments value + reset", async () => {
    const onSubmit = vi.fn();
    const { container } = render(<BoundFormHarness locale="en-US" onSubmit={onSubmit} />);

    // Single DatePicker input is labeled by "Due date" (not generic "Date") and described by its hint
    const dueDateInput = screen.getByRole("textbox", { name: "Due date" });
    expect(dueDateInput.getAttribute("aria-describedby")).toBeTruthy();
    const dueDescId = dueDateInput.getAttribute("aria-describedby")!.split(" ")[0]!;
    expect(document.getElementById(dueDescId)?.textContent).toBe("Deadline for review");

    // DateRangePicker start and end inputs both expose field label + start/end distinction + description
    const rangeStartInput = screen.getByRole("textbox", { name: "Active window Start date" });
    const rangeEndInput = screen.getByRole("textbox", { name: "Active window End date" });
    expect(rangeStartInput.getAttribute("aria-describedby")).toBeTruthy();
    expect(rangeEndInput.getAttribute("aria-describedby")).toBeTruthy();

    // Attachments group and upload trigger expose field label and description
    const attachmentsGroup = screen.getByRole("group", { name: "Attachments" });
    const uploadTrigger = screen.getByRole("button", { name: /Attachments.*Choose files/i });
    expect(attachmentsGroup.getAttribute("aria-describedby")).toBeTruthy();
    expect(uploadTrigger.getAttribute("aria-describedby")).toBeTruthy();

    // Submit empty -> validation marks Due date, Active window inputs, Scheduled time, and Attachments invalid
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    const scheduleInput = screen.getByLabelText(/Scheduled time/);
    await waitFor(() => {
      expect(dueDateInput.getAttribute("aria-invalid")).toBe("true");
      expect(rangeStartInput.getAttribute("aria-invalid")).toBe("true");
      expect(rangeEndInput.getAttribute("aria-invalid")).toBe("true");
      expect(scheduleInput.getAttribute("aria-invalid")).toBe("true");
      expect(uploadTrigger.getAttribute("aria-invalid")).toBe("true");
    });
    const describedText = (el: Element) =>
      (el.getAttribute("aria-describedby") ?? "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
    expect(describedText(dueDateInput)).toContain("Fill in this field.");
    expect(describedText(rangeStartInput)).toContain("Fill in this field.");
    expect(describedText(rangeEndInput)).toContain("Fill in this field.");
    expect(describedText(uploadTrigger)).toContain("Fill in this field.");
    expect(onSubmit).not.toHaveBeenCalled();

    // Fill Due date and Active window via text inputs
    fireEvent.input(dueDateInput, { target: { value: "07/01/2026" } });
    fireEvent.blur(dueDateInput);
    fireEvent.input(rangeStartInput, { target: { value: "07/01/2026" } });
    fireEvent.blur(rangeStartInput);
    fireEvent.input(rangeEndInput, { target: { value: "07/05/2026" } });
    fireEvent.blur(rangeEndInput);

    // Select a file via field.Attachments without any manual setFieldValue wiring
    const report = new File(["quarterly"], "report.txt", { type: "text/plain" });
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(fileInput, { target: { files: [report] } });
    await waitFor(() => expect(screen.getByText("report.txt")).toBeTruthy());

    // RadioGroup & JsonEditor & DateTimePicker updates
    fireEvent.click(screen.getByRole("radio", { name: "High" }));
    const payloadInput = screen.getByLabelText(/Job payload/);
    fireEvent.change(payloadInput, { target: { value: '{"retries":3}' } });
    fireEvent.input(scheduleInput, { target: { value: "2026-07-01 09:30" } });
    fireEvent.change(scheduleInput, { target: { value: "2026-07-01 09:30" } });
    fireEvent.blur(scheduleInput);

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          dueDate: "2026-07-01",
          dateRange: ["2026-07-01", "2026-07-05"],
          priority: "high",
          payload: '{"retries":3}',
          scheduledAt: "2026-07-01T09:30",
          attachments: [report],
        }),
      ),
    );

    // Resetting the form clears the bound AttachmentField UI state too
    fireEvent.click(screen.getByRole("button", { name: "Reset form" }));
    await waitFor(() => expect(screen.queryByText("report.txt")).toBeNull());
  });
});
