// Round a fractional micro-USD up once per event, never per token.
export function priceMicroUsd(units: bigint, microUsdPerMillion: bigint) {
  if (units < 0n || microUsdPerMillion < 0n) throw new RangeError("Negative price or units");
  return (units * microUsdPerMillion + 999_999n) / 1_000_000n;
}

export interface TokenPrices {
  inputPricePerMillion: number | null;
  outputPricePerMillion: number | null;
}

export function estimateTokenCost(
  usage: { promptTokens: number; completionTokens: number },
  prices: TokenPrices,
) {
  // Both sides share the denominator. Rounding each side would overcharge small calls.
  const weighted =
    BigInt(usage.promptTokens) * BigInt(prices.inputPricePerMillion ?? 0) +
    BigInt(usage.completionTokens) * BigInt(prices.outputPricePerMillion ?? 0);
  return priceMicroUsd(weighted, 1n);
}
