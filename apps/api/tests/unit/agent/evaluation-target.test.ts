import { expect, it } from "vitest";

import { runBody } from "../../../src/modules/agent/evaluations/schema";
import { regressionTarget } from "../../../src/modules/agent/evaluations/target";

it("accepts the published default, a positive version or a draft without caller-provided snapshots", () => {
  const agentSlug = "copilot";
  for (const target of [{}, { versionNumber: 2 }, { target: "draft" }]) {
    const request = { agentSlug, ...target };
    expect(runBody.parse(request)).toEqual(request);
  }
  for (const invalid of [
    { target: "draft", versionNumber: 1 },
    { versionNumber: 0 },
    { versionNumber: 1.5 },
    { versionNumber: 2147483648 },
    { target: "latest" },
    { promptSnapshot: "prompt" },
    { configSnapshot: {} },
  ])
    expect(runBody.safeParse({ agentSlug, ...invalid }).success).toBe(false);
});

it("uses only the frozen model assignment and preserves the exact evaluation prompt", () => {
  const modelConfig = {
    modelId: crypto.randomUUID(),
    api: "responses",
    reasoningEffort: null,
    attemptTimeoutMs: 42000,
  };
  const configSnapshot = { modelConfig, modelName: "Example", bindingCounts: { skills: 1 } };
  for (const promptSnapshot of ["", "  line one\nline two  "]) {
    expect(regressionTarget({ promptSnapshot, configSnapshot })).toEqual({
      systemPrompt: promptSnapshot,
      config: modelConfig,
    });
  }
  expect(() => regressionTarget({ promptSnapshot: null, configSnapshot })).toThrow();
  expect(() => regressionTarget({ promptSnapshot: "", configSnapshot: null })).toThrow();
  expect(() =>
    regressionTarget({ promptSnapshot: "", configSnapshot: { modelConfig: {} } }),
  ).toThrow();
});
