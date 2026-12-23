export type MemoryPhase = "recall" | "reembed" | "reconcile";
export type MemoryErrorCode =
  | "quota_exceeded"
  | "timeout"
  | "aborted"
  | "conflict"
  | "dimension_mismatch"
  | "model_changed"
  | "invalid_model_output"
  | "upstream_error"
  | "store_error";

export class MemoryError extends Error {
  constructor(
    readonly phase: MemoryPhase,
    readonly code: MemoryErrorCode,
  ) {
    super(`Agent Memory ${phase}: ${code}`);
    this.name = "MemoryError";
  }
}

export function memoryError(phase: MemoryPhase, cause: unknown, signal?: AbortSignal) {
  if (cause instanceof MemoryError) return cause;
  if (signal?.aborted) {
    return new MemoryError(phase, signal.reason?.name === "TimeoutError" ? "timeout" : "aborted");
  }
  return new MemoryError(phase, "store_error");
}

export async function modelCall<T>(
  phase: MemoryPhase,
  call: () => Promise<T>,
  signal?: AbortSignal,
) {
  try {
    signal?.throwIfAborted();
    return await call();
  } catch (cause) {
    if (cause instanceof MemoryError) throw cause;
    if (signal?.aborted) throw memoryError(phase, cause, signal);
    const error = cause as { name?: string; status?: number; code?: string } | undefined;
    const code =
      error?.name === "TimeoutError" || error?.code === "ETIMEDOUT"
        ? "timeout"
        : error?.name === "AbortError"
          ? "aborted"
          : error?.status === 402 || error?.status === 429
            ? "quota_exceeded"
            : error?.name === "ZodError" ||
                error?.name === "SyntaxError" ||
                error?.code === "structured-output-validation-failed" ||
                error?.code === "structured-output-parse-failed" ||
                error?.code === "structured-output-missing-result"
              ? "invalid_model_output"
              : "upstream_error";
    throw new MemoryError(phase, code);
  }
}
