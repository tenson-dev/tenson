import { expect, it } from "vitest";

import { attachmentSubmissionKey } from "../../src/agent/attachments";

it("identifies an attachment submission by ordered files and explicit choices only", () => {
  const options = { skillName: "summarize", modelId: "vision", reasoningEffort: "high" };
  const key = attachmentSubmissionKey("Review", [1, 2], options);
  const retry = {
    pageContext: { filters: { page: 2 } },
    reasoningEffort: "high",
    modelId: "vision",
    skillName: "summarize",
  };
  expect(attachmentSubmissionKey("Review", [1, 2], retry)).toBe(key);
  expect(attachmentSubmissionKey("Revise", [1, 2], options)).not.toBe(key);
  expect(attachmentSubmissionKey("Review", [2, 1], options)).not.toBe(key);
  for (const change of [
    { skillName: "translate" },
    { modelId: "text" },
    { reasoningEffort: "low" },
  ]) {
    expect(attachmentSubmissionKey("Review", [1, 2], { ...options, ...change })).not.toBe(key);
  }
  expect(attachmentSubmissionKey("Review", [1], { reasoningEffort: null })).not.toBe(
    attachmentSubmissionKey("Review", [1], {}),
  );
});
