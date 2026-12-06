import { type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

export interface ApiFetchResult<TData = unknown> {
  data?: TData;
  error?: { message?: string } | null;
  response: Pick<Response, "ok"> & { status?: number };
}

export interface ApiActionRunContext {
  idempotencyKey: string;
}

export interface ApiActionOptions<TData = unknown> {
  fallbackError: string;
  networkError?: string;
  successMessage?: string | ((data: TData | undefined) => string);
  invalidateKeys?: readonly QueryKey[];
  onSuccess?: (data: TData | undefined) => void | Promise<void>;
}

export interface ApiActionPorts {
  notifyError: (message: string) => void;
  notifySuccess: (message: string) => void;
  invalidateQueryKeys: (keys: readonly QueryKey[]) => Promise<void>;
}

export interface IdempotencyKeyTracker {
  acquire: () => string;
  onOutcome: (outcome: { ok: boolean; status?: number; networkError?: boolean }) => void;
  reset: () => void;
}

const DEFAULT_NETWORK_ERROR = "无法连接服务端，请检查网络后重试";

export function createIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Tracks a stable `Idempotency-Key` per user submission intent:
 * - Preserves the same key across retries after transient network disconnects, 408/429, or 5xx errors.
 * - Clears the key after 2xx success or deterministic 4xx client errors (so edited resubmissions get a fresh key).
 */
export function createIdempotencyKeyTracker(
  keyGenerator: () => string = createIdempotencyKey,
): IdempotencyKeyTracker {
  let activeKey: string | null = null;

  return {
    acquire() {
      if (!activeKey) {
        activeKey = keyGenerator();
      }
      return activeKey;
    },
    onOutcome(outcome) {
      if (outcome.ok) {
        activeKey = null;
        return;
      }
      if (outcome.networkError) {
        // Keep activeKey so retrying an uncertain network failure replays safely on the server.
        return;
      }
      const status = outcome.status;
      if (status !== undefined && (status >= 500 || status === 408 || status === 429)) {
        // Keep activeKey across transient server/timeout/rate-limit retries.
        return;
      }
      // Deterministic 4xx (validation, conflict, permission): clear so edited retries do not clash.
      activeKey = null;
    },
    reset() {
      activeKey = null;
    },
  };
}

/**
 * Executes a typed OpenAPI mutation with uniform HTTP error reporting, network-disconnect
 * recovery, per-intent `Idempotency-Key` propagation, success toasts, and TanStack Query invalidation.
 */
export async function executeApiAction<TData = unknown>(
  run: (context: ApiActionRunContext) => Promise<ApiFetchResult<TData>>,
  options: ApiActionOptions<TData>,
  ports: ApiActionPorts,
  idempotencyTracker?: IdempotencyKeyTracker,
): Promise<{ ok: true; data: TData | undefined } | { ok: false }> {
  const idempotencyKey = idempotencyTracker ? idempotencyTracker.acquire() : createIdempotencyKey();
  let result: ApiFetchResult<TData>;
  try {
    result = await run({ idempotencyKey });
  } catch {
    idempotencyTracker?.onOutcome({ ok: false, networkError: true });
    ports.notifyError(options.networkError ?? DEFAULT_NETWORK_ERROR);
    return { ok: false };
  }

  if (!result.response.ok) {
    idempotencyTracker?.onOutcome({ ok: false, status: result.response.status });
    ports.notifyError(result.error?.message || options.fallbackError);
    return { ok: false };
  }

  idempotencyTracker?.onOutcome({ ok: true, status: result.response.status });

  if (options.successMessage) {
    const message =
      typeof options.successMessage === "function"
        ? options.successMessage(result.data)
        : options.successMessage;
    ports.notifySuccess(message);
  }

  // Post-success cache invalidation and hooks must never misreport an already-committed
  // 2xx write as a network failure or flip `ok` to `false`.
  if (options.invalidateKeys && options.invalidateKeys.length > 0) {
    try {
      await ports.invalidateQueryKeys(options.invalidateKeys);
    } catch {
      // Cache refresh failures are non-fatal once the server write succeeded.
    }
  }

  if (options.onSuccess) {
    try {
      await options.onSuccess(result.data);
    } catch {
      // Preserve `{ ok: true }` so dialogs do not invite duplicate submissions.
    }
  }

  return { ok: true, data: result.data };
}

export function useApiAction() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const mountedRef = useRef(true);
  const idempotencyTrackerRef = useRef<IdempotencyKeyTracker | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = async <TData = unknown>(
    action: (context: ApiActionRunContext) => Promise<ApiFetchResult<TData>>,
    options: ApiActionOptions<TData>,
  ): Promise<boolean> => {
    if (pendingRef.current) {
      return false;
    }
    if (!idempotencyTrackerRef.current) {
      idempotencyTrackerRef.current = createIdempotencyKeyTracker();
    }
    pendingRef.current = true;
    setPending(true);
    try {
      const outcome = await executeApiAction(
        action,
        options,
        {
          notifyError: (msg) => toast.error(msg),
          notifySuccess: (msg) => toast.success(msg),
          invalidateQueryKeys: async (keys) => {
            await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
          },
        },
        idempotencyTrackerRef.current ?? undefined,
      );
      return outcome.ok;
    } finally {
      pendingRef.current = false;
      if (mountedRef.current) {
        setPending(false);
      }
    }
  };

  const resetIdempotencyKey = () => {
    idempotencyTrackerRef.current?.reset();
  };

  return { pending, run, resetIdempotencyKey };
}
