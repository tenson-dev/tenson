import { act } from "@testing-library/react";
import { createAgent, type AgentStep } from "@ui-sdk/react/agent";
import { expect } from "vitest";

let approved = false;
let consequence: string | undefined;
export const agent = createAgent({
  allow: (step) => {
    if (!step.confirm) return true;
    consequence = step.confirm;
    return approved;
  },
});

export async function performAgentAction(step: AgentStep) {
  await act(async () => {
    const result = await agent.act({ steps: [step] });
    expect(result.ok, result.error?.message).toBe(true);
  });
}

// A missing or ambiguous control also makes act() fail. Require the actual localized
// consequence and no mutation before repeating the same step with explicit approval.
export async function confirmAgentAction(
  target: AgentStep | string,
  expected: string,
  assertUnchanged: () => void,
) {
  const step = typeof target === "string" ? { ref: target, action: "press" } : target;
  consequence = undefined;
  await act(async () => {
    const result = await agent.act({ steps: [step] });
    expect(result.ok, result.error?.message).toBe(false);
    expect(consequence, result.error?.message).toContain(expected);
  });
  assertUnchanged();
  approved = true;
  try {
    await performAgentAction(step);
  } finally {
    approved = false;
  }
}
