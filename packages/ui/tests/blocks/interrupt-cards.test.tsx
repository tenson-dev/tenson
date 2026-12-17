// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { FormInterruptCard, InterruptChoice } from "@workspace/ui/blocks/form-interrupt-card";
import { HitlApprovalCard } from "@workspace/ui/blocks/hitl-approval-card";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

const actions = {
  title: "Review",
  submitLabel: "Approve",
  cancelLabel: "Reject",
  onSubmit: vi.fn(),
  onCancel: vi.fn(),
};
const items = [
  { value: "one", label: "One" },
  { value: "all", label: "All" },
];
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("renders only edited fields in the approval diff and keeps controls named on the server", () => {
  const html = renderToStaticMarkup(
    <HitlApprovalCard
      {...actions}
      changes={[
        { label: "Count", before: "1", after: "3" },
        { label: "Unchanged", before: "2", after: "2" },
      ]}
    >
      <InterruptChoice label="Scope" items={items} value="one" onChange={vi.fn()} segmented />
    </HitlApprovalCard>,
  );
  expect(html).toContain("Count");
  expect(html).toContain("<ins>3</ins>");
  expect(html).not.toContain("Unchanged");
  expect(html).toContain("aria-labelledby=");
});

it("requires a choice and lets the reviewer decline without submitting", () => {
  render(
    <FormInterruptCard {...actions} invalid>
      <InterruptChoice label="Scope" items={items} value={null} onChange={vi.fn()} />
    </FormInterruptCard>,
  );
  expect(screen.getByRole("combobox", { name: "Scope" }).hasAttribute("aria-required")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  expect(actions.onSubmit).not.toHaveBeenCalled();
  expect(actions.onCancel).toHaveBeenCalledOnce();
});

it("requires human confirmation for an automated approval", async () => {
  const agent = createAgent();
  const onSubmit = vi.fn();
  render(
    <HitlApprovalCard {...actions} onSubmit={onSubmit} changes={[]}>
      <InterruptChoice label="Scope" items={items} value="one" onChange={vi.fn()} segmented />
    </HitlApprovalCard>,
  );
  expect(agent.snapshot().map((entry) => entry.label)).toEqual(
    expect.arrayContaining(["Scope", "Approve", "Reject"]),
  );
  expect((await agent.act({ steps: [{ ref: "Approve", action: "press" }] })).ok).toBe(false);
  expect(onSubmit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(onSubmit).toHaveBeenCalledOnce();
});
