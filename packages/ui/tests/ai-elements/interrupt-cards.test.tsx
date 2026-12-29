// @vitest-environment happy-dom
import { Confirmation } from "@tenson/ui/ai-elements/confirmation";
import { FormInterrupt, FormInterruptChoice } from "@tenson/ui/ai-elements/form-interrupt";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

const actions = {
  title: "Review",
  submitLabel: "Approve",
  cancelLabel: "Reject",
  onSubmit: vi.fn(),
  onCancel: vi.fn(),
};
const decision = { submit: "Allow creation.", cancel: "Prevent creation." };
const items = [
  { value: "one", label: "One" },
  { value: "all", label: "All" },
];
const agent = createAgent();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("renders only edited fields in the approval diff and keeps controls named on the server", () => {
  const html = renderToStaticMarkup(
    <Confirmation
      {...actions}
      agentConfirm={decision}
      changes={[
        { label: "Count", before: "1", after: "3" },
        { label: "Unchanged", before: "2", after: "2" },
      ]}
    >
      <FormInterruptChoice label="Scope" items={items} value="one" onChange={vi.fn()} segmented />
    </Confirmation>,
  );
  expect(html).toContain("Count");
  expect(html).toContain("<ins>3</ins>");
  expect(html).not.toContain("Unchanged");
  expect(html).toContain("aria-labelledby=");
});

it("requires a choice and lets the reviewer decline without submitting", () => {
  render(
    <FormInterrupt {...actions} invalid>
      <FormInterruptChoice label="Scope" items={items} value={null} onChange={vi.fn()} />
    </FormInterrupt>,
  );
  expect(screen.getByRole("combobox", { name: "Scope" }).hasAttribute("aria-required")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  expect(actions.onSubmit).not.toHaveBeenCalled();
  expect(actions.onCancel).toHaveBeenCalledOnce();
});

it("requires human confirmation for an automated approval", async () => {
  const onSubmit = vi.fn();
  render(
    <Confirmation {...actions} agentConfirm={decision} onSubmit={onSubmit} changes={[]}>
      <FormInterruptChoice label="Scope" items={items} value="one" onChange={vi.fn()} segmented />
    </Confirmation>,
  );
  expect(
    agent
      .snapshot()
      .filter((entry) => !entry.offPage)
      .map((entry) => entry.label),
  ).toEqual(expect.arrayContaining(["Scope", "Approve", "Reject"]));
  expect((await agent.act({ steps: [{ ref: "Approve", action: "press" }] })).ok).toBe(false);
  expect((await agent.act({ steps: [{ ref: "Reject", action: "press" }] })).ok).toBe(false);
  expect(actions.onCancel).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(onSubmit).toHaveBeenCalledOnce();
});

it("lets the agent cancel a form without deciding an approval", async () => {
  render(
    <FormInterrupt {...actions} cancelLabel="Cancel">
      Choose scope
    </FormInterrupt>,
  );
  expect((await agent.act({ steps: [{ ref: "Cancel", action: "press" }] })).ok).toBe(true);
  expect(actions.onCancel).toHaveBeenCalledOnce();
  expect(actions.onSubmit).not.toHaveBeenCalled();
});
