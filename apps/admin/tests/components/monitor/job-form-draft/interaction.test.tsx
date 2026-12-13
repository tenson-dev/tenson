import { cleanup, render, fireEvent, screen } from "@testing-library/react";
// @vitest-environment happy-dom
import { act } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type JobHandlerDescriptor, useJobFormDraft } from "@/components/monitor/job-form-draft";
import { loadAdminMessages } from "@/i18n/messages";

const HANDLERS: readonly JobHandlerDescriptor[] = [
  {
    handlerKey: "system.health-probe",
    name: "System health",
    description: "",
    payloadHint: "",
    defaultPayload: { includeRedis: true },
  },
];

function JobDraftForm({
  handlers,
  save,
}: {
  handlers: readonly JobHandlerDescriptor[];
  save: Parameters<typeof useJobFormDraft>[2];
}) {
  const { form, handlerKey } = useJobFormDraft(null, handlers, save);
  return (
    <form.AppForm>
      <form.Form>
        <form.AppField name="name">
          {(field) => <field.Text id="job-name" label="Job name" />}
        </form.AppField>
        <form.AppField name="payloadText">
          {(field) => <field.Textarea id="job-payload" label="Payload" />}
        </form.AppField>
        <button disabled={!handlerKey} type="submit">
          Save
        </button>
      </form.Form>
    </form.AppForm>
  );
}

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

describe("Scheduled Job draft editor", () => {
  it("submits the visible handler default after loading and preserves intentional payload edits", async () => {
    const messages = await loadAdminMessages("en-US");
    const save = vi.fn(async () => undefined);
    const editor = (handlers: readonly JobHandlerDescriptor[]) => (
      <IntlProvider locale="en-US" messages={messages}>
        <JobDraftForm handlers={handlers} save={save} />
      </IntlProvider>
    );
    const { rerender, container } = render(editor([]));
    try {
      const name = container.querySelector<HTMLInputElement>("#job-name")!;
      const payload = container.querySelector<HTMLTextAreaElement>("#job-payload")!;
      const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
      expect(submit.disabled).toBe(true);
      expect(payload.value).toBe("");

      fireEvent.input(name, { target: { value: "Health probe" } });
      rerender(editor(HANDLERS));
      expect(submit.disabled).toBe(false);
      expect(payload.value).toBe('{\n  "includeRedis": true\n}');
      await act(async () => submit.click());
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({
          name: "Health probe",
          handlerKey: "system.health-probe",
          payload: { includeRedis: true },
        }),
      );

      fireEvent.input(payload, { target: { value: "[" } });
      await act(async () => submit.click());
      expect(save).toHaveBeenCalledTimes(1);
      expect(container.querySelector("#job-payload-error")).not.toBeNull();

      fireEvent.input(payload, { target: { value: "" } });
      rerender(editor([...HANDLERS]));
      expect(payload.value).toBe("");
      await act(async () => submit.click());
      expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ payload: null }));
    } finally {
      cleanup();
    }
  });
});
