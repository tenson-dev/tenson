// Round a fractional micro-USD up once per event, never per token.
export function priceMicroUsd(units: bigint, microUsdPerMillion: bigint) {
  if (units < 0n || microUsdPerMillion < 0n) throw new RangeError("Negative price or units");
  return (units * microUsdPerMillion + 999_999n) / 1_000_000n;
}
