import { expect, it } from "vitest";

import { transcriptionTokenUsage } from "../../../src/modules/agent/models/transcription";

it("uses the provider total or a complete pair of input and output counts", () => {
  expect(transcriptionTokenUsage(undefined)).toBeUndefined();
  expect(transcriptionTokenUsage({})).toBeUndefined();
  expect(transcriptionTokenUsage({ input_tokens: 4 })).toBeUndefined();
  expect(transcriptionTokenUsage({ total_tokens: 0, input_tokens: 2, output_tokens: 3 })).toEqual({
    metricCode: "ai.tokens",
    quantity: 0n,
    costMicroUsd: 0n,
  });
  expect(transcriptionTokenUsage({ input_tokens: 2, output_tokens: 3 })?.quantity).toBe(5n);
  expect(transcriptionTokenUsage({ prompt_tokens: 1, completion_tokens: 2 })?.quantity).toBe(3n);
});

it.each([
  [0, 0n],
  [0.0000001, 1n],
  [0.000123, 123n],
  [0.000123001, 124n],
  [1.005, 1005000n],
] as const)(
  "rounds a cost-only report of %s USD up to whole microdollars",
  (cost, costMicroUsd) => {
    expect(transcriptionTokenUsage({ cost })).toEqual({
      metricCode: "ai.tokens",
      quantity: 0n,
      costMicroUsd,
    });
  },
);
