import { expect, it } from "vitest";

import { estimateTokenCost } from "../src";

it("rounds the combined input and output once per event in micro-USD", () => {
  const usage = { promptTokens: 1, completionTokens: 2 };
  expect(
    estimateTokenCost(usage, { inputPricePerMillion: 500000, outputPricePerMillion: 250000 }),
  ).toBe(1n);
  expect(estimateTokenCost(usage, { inputPricePerMillion: null, outputPricePerMillion: 1 })).toBe(
    1n,
  );
  expect(
    estimateTokenCost(usage, { inputPricePerMillion: null, outputPricePerMillion: null }),
  ).toBe(0n);
  expect(
    estimateTokenCost(
      { promptTokens: 1000000001, completionTokens: 0 },
      { inputPricePerMillion: 1000000001, outputPricePerMillion: null },
    ),
  ).toBe(1000000002001n);
});
