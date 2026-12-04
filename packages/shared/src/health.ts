export type HealthCheckResult =
  | { ok: true; latencyMs: number }
  | { ok: false; latencyMs: number; error: string };

export async function measureHealthCheck(probe: () => Promise<void>): Promise<HealthCheckResult> {
  const startedAt = performance.now();
  try {
    await probe();
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - startedAt),
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - startedAt),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
