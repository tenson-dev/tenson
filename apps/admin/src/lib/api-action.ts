import { useQueryClient } from "@tanstack/react-query";
import { createApiClient } from "@workspace/api-client";
import { toast } from "@workspace/ui/components/toast";
import { useCallback, useEffect, useRef, useState } from "react";

import { loadBrowserTranslator } from "../i18n/browser-messages";
import { getBrowserApiHeaders } from "../i18n/preferences";
import { type AppQueryKey, invalidateQueryScope } from "./query-keys";

export type ApiFetchClient = ReturnType<typeof createApiClient>["fetchClient"];

export interface ApiFetchResult<TData = unknown> {
  data?: TData;
  error?: { message?: string; details?: unknown } | null;
  response: Pick<Response, "ok"> & { status?: number; headers?: Pick<Headers, "get"> };
}

export interface ApiActionOptions<TData = unknown> {
  fallbackError: string;
  networkError?: string;
  notifyError?: ApiActionPorts["notifyError"];
  successMessage?: string | ((data: TData | undefined) => string);
  invalidateKeys?: readonly AppQueryKey[];
  /**
   * Invoked after a committed 2xx mutation only while the owning view is still mounted.
   */
  onSuccess?: (data: TData | undefined) => void | Promise<void>;
}

export interface ApiActionPorts {
  notifyError: (message: string) => void;
  notifySuccess: (message: string) => void;
  invalidateQueryKeys: (keys: readonly AppQueryKey[]) => Promise<void>;
  /** Custom fetch adapter for testing or intercepting requests through the seam. */
  fetch?: typeof fetch;
  /** Guards post-success UI callbacks (`onSuccess`) against unmounted state updates. */
  isMounted?: () => boolean;
}

export interface IdempotencyKeyTracker {
  acquire: (fingerprint: string) => string;
  onOutcome: (outcome: {
    ok: boolean;
    status?: number;
    networkError?: boolean;
    inFlight?: boolean;
  }) => void;
}

const GENERIC_VALIDATION_MESSAGE = "Request validation failed";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function extractValidationDetailsMessage(details: unknown): string | null {
  if (!Array.isArray(details)) return null;
  const messages = Array.from(
    new Set(
      details
        .map((item) =>
          item && typeof item === "object" && "message" in item && typeof item.message === "string"
            ? item.message.trim()
            : "",
        )
        .filter(Boolean),
    ),
  );
  return messages.length > 0 ? messages.slice(0, 3).join("；") : null;
}

export function formatApiErrorMessage(
  error: { message?: string; details?: unknown } | null | undefined,
  fallbackError: string,
): string {
  const detailsMessage = extractValidationDetailsMessage(error?.details);
  const rawMessage = error?.message?.trim();
  if (detailsMessage && (!rawMessage || rawMessage === GENERIC_VALIDATION_MESSAGE)) {
    return detailsMessage;
  }
  return rawMessage || detailsMessage || fallbackError;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export function createIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    return `idem-${bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(16)))}`;
  }
  return `idem-${Date.now().toString(36)}`;
}

/**
 * Tracks a stable `Idempotency-Key` bound to a request fingerprint (`method|url|body`):
 * - Reuses the same key across retries of the identical request after network disconnects, 408/429, or 5xx.
 * - Automatically rotates when the request target or payload changes, or after 2xx / deterministic 4xx.
 */
export function createIdempotencyKeyTracker(
  keyGenerator: () => string = createIdempotencyKey,
): IdempotencyKeyTracker {
  let active: { fingerprint: string; key: string } | null = null;

  return {
    acquire(fingerprint: string) {
      if (active && active.fingerprint === fingerprint) {
        return active.key;
      }
      const key = keyGenerator();
      active = { fingerprint, key };
      return key;
    },
    onOutcome(outcome) {
      if (outcome.ok) {
        active = null;
        return;
      }
      if (outcome.networkError || outcome.inFlight) {
        return;
      }
      const status = outcome.status;
      if (status !== undefined && (status >= 500 || status === 408 || status === 429)) {
        return;
      }
      active = null;
    },
  };
}

async function computeBodyFingerprint(request: Request): Promise<string> {
  try {
    const buffer = await request.clone().arrayBuffer();
    if (typeof globalThis.crypto?.subtle?.digest === "function") {
      const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
      return bytesToHex(new Uint8Array(digest));
    }
    return bytesToHex(new Uint8Array(buffer));
  } catch {
    return `unreadable:${createIdempotencyKey()}`;
  }
}

/**
 * Builds a typed OpenAPI fetch client that automatically injects an intent-scoped `Idempotency-Key`
 * header on every mutating HTTP request (`POST`/`PUT`/`PATCH`/`DELETE`).
 */
export function createIdempotentApiClient(
  tracker: IdempotencyKeyTracker,
  baseFetch: typeof fetch = (...args) => globalThis.fetch(...args),
  options?: { baseUrl?: string },
): ApiFetchClient {
  const { fetchClient } = createApiClient({
    fetch: baseFetch,
    getHeaders: getBrowserApiHeaders,
    ...(options?.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
  });

  fetchClient.use({
    async onRequest({ request }) {
      const method = request.method.toUpperCase();
      if (!MUTATING_METHODS.has(method) || request.headers.has("Idempotency-Key")) {
        return request;
      }

      const bodyFingerprint = await computeBodyFingerprint(request);
      const fingerprint = `${method}|${request.url}|${bodyFingerprint}`;
      const idempotencyKey = tracker.acquire(fingerprint);
      request.headers.set("Idempotency-Key", idempotencyKey);
      return request;
    },
  });

  return fetchClient;
}

/**
 * Executes a typed OpenAPI mutation with automatic `Idempotency-Key` injection, uniform HTTP error
 * reporting, network-disconnect recovery, mounted-safe `onSuccess`, and TanStack Query invalidation.
 */
export async function executeApiAction<TData = unknown>(
  run: (api: ApiFetchClient) => Promise<ApiFetchResult<TData>>,
  options: ApiActionOptions<TData>,
  ports: ApiActionPorts,
  idempotencyTracker: IdempotencyKeyTracker = createIdempotencyKeyTracker(),
  scopedClient?: ApiFetchClient,
): Promise<{ ok: true; data: TData | undefined } | { ok: false }> {
  const client = scopedClient ?? createIdempotentApiClient(idempotencyTracker, ports.fetch);
  const notifyError = options.notifyError ?? ports.notifyError;

  let result: ApiFetchResult<TData>;
  try {
    result = await run(client);
  } catch {
    idempotencyTracker.onOutcome({ ok: false, networkError: true });
    notifyError(options.networkError ?? (await loadBrowserTranslator())("shell.networkError"));
    return { ok: false };
  }

  if (!result.response.ok) {
    const inFlight =
      result.response.status === 409 &&
      result.response.headers?.get("Idempotency-In-Flight") === "true";
    idempotencyTracker.onOutcome({ ok: false, status: result.response.status, inFlight });
    notifyError(formatApiErrorMessage(result.error, options.fallbackError));
    return { ok: false };
  }

  idempotencyTracker.onOutcome({ ok: true, status: result.response.status });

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

  if (options.onSuccess && (ports.isMounted ? ports.isMounted() : true)) {
    try {
      await options.onSuccess(result.data);
    } catch {
      // Preserve `{ ok: true }` so dialogs do not invite duplicate submissions.
    }
  }

  return { ok: true, data: result.data };
}

export function useApiAction(scopedClient?: ApiFetchClient) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const mountedRef = useRef(true);
  const executorRef = useRef<{
    tracker: IdempotencyKeyTracker;
    client: ApiFetchClient;
  } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = useCallback(
    async <TData = unknown>(
      action: (api: ApiFetchClient) => Promise<ApiFetchResult<TData>>,
      options: ApiActionOptions<TData>,
    ): Promise<boolean> => {
      if (pendingRef.current) {
        return false;
      }
      if (!scopedClient && !executorRef.current) {
        const tracker = createIdempotencyKeyTracker();
        executorRef.current = {
          tracker,
          client: createIdempotentApiClient(tracker),
        };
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
              await invalidateQueryScope(queryClient, keys);
            },
            isMounted: () => mountedRef.current,
          },
          executorRef.current?.tracker,
          scopedClient ?? executorRef.current?.client,
        );
        return outcome.ok;
      } finally {
        pendingRef.current = false;
        if (mountedRef.current) {
          setPending(false);
        }
      }
    },
    [queryClient, scopedClient],
  );

  return { pending, run };
}
