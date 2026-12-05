import { type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

export interface ApiFetchResult<TData = unknown> {
  data?: TData;
  error?: { message?: string } | null;
  response: Pick<Response, "ok">;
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

const DEFAULT_NETWORK_ERROR = "无法连接服务端，请检查网络后重试";

/**
 * Executes a typed OpenAPI mutation with uniform HTTP error reporting, network-disconnect
 * recovery, success toasts, and TanStack Query invalidation.
 */
export async function executeApiAction<TData = unknown>(
  run: () => Promise<ApiFetchResult<TData>>,
  options: ApiActionOptions<TData>,
  ports: ApiActionPorts,
): Promise<{ ok: true; data: TData | undefined } | { ok: false }> {
  let result: ApiFetchResult<TData>;
  try {
    result = await run();
  } catch {
    ports.notifyError(options.networkError ?? DEFAULT_NETWORK_ERROR);
    return { ok: false };
  }

  if (!result.response.ok) {
    ports.notifyError(result.error?.message || options.fallbackError);
    return { ok: false };
  }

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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = async <TData = unknown>(
    action: () => Promise<ApiFetchResult<TData>>,
    options: ApiActionOptions<TData>,
  ): Promise<boolean> => {
    if (pendingRef.current) {
      return false;
    }
    pendingRef.current = true;
    setPending(true);
    try {
      const outcome = await executeApiAction(action, options, {
        notifyError: (msg) => toast.error(msg),
        notifySuccess: (msg) => toast.success(msg),
        invalidateQueryKeys: async (keys) => {
          await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
        },
      });
      return outcome.ok;
    } finally {
      pendingRef.current = false;
      if (mountedRef.current) {
        setPending(false);
      }
    }
  };

  return { pending, run };
}
