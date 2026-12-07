import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@workspace/ui/components/toast";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  type ApiActionOptions,
  type ApiActionPorts,
  type ApiFetchClient,
  type ApiFetchResult,
  createIdempotencyKeyTracker,
  createIdempotentApiClient,
  executeApiAction,
  type IdempotencyKeyTracker,
} from "./api-action";
import { invalidateQueryScope } from "./query-keys";

export interface ConfirmActionState<TTarget> {
  open: boolean;
  target: TTarget | null;
  pending: boolean;
}

export type ConfirmActionExecutor<TTarget> = (
  target: TTarget,
  run: <TData = unknown>(
    action: (api: ApiFetchClient) => Promise<ApiFetchResult<TData>>,
    options: ApiActionOptions<TData>,
  ) => Promise<boolean>,
) => Promise<boolean>;

export interface ConfirmActionController<TTarget> {
  getState: () => ConfirmActionState<TTarget>;
  request: (target: TTarget) => void;
  setOpen: (nextOpen: boolean) => void;
  confirm: (executor: ConfirmActionExecutor<TTarget>) => Promise<boolean>;
}

/**
 * Pure state machine for confirmation-gated API mutations:
 * - Blocks dialog dismissal while a mutation is in flight (`pending === true`).
 * - Guards against concurrent double-confirm clicks.
 * - Closes the dialog ONLY when the server commits a 2xx response, leaving it open on 4xx/5xx or
 *   network disconnect so the user can safely retry with the same `Idempotency-Key`.
 */
export function createConfirmActionController<TTarget>(
  ports: ApiActionPorts,
  options?: {
    onStateChange?: (state: ConfirmActionState<TTarget>) => void;
    idempotencyTracker?: IdempotencyKeyTracker;
    baseUrl?: string;
  },
): ConfirmActionController<TTarget> {
  const tracker = options?.idempotencyTracker ?? createIdempotencyKeyTracker();
  const client = createIdempotentApiClient(
    tracker,
    ports.fetch,
    options?.baseUrl !== undefined ? { baseUrl: options.baseUrl } : undefined,
  );

  let state: ConfirmActionState<TTarget> = {
    open: false,
    target: null,
    pending: false,
  };

  const emit = (next: ConfirmActionState<TTarget>) => {
    state = next;
    options?.onStateChange?.(state);
  };

  return {
    getState: () => state,
    request(target: TTarget) {
      if (state.pending) return;
      emit({ open: true, target, pending: false });
    },
    setOpen(nextOpen: boolean) {
      if (!nextOpen && state.pending) return;
      emit({ ...state, open: nextOpen });
    },
    async confirm(executor: ConfirmActionExecutor<TTarget>): Promise<boolean> {
      if (state.pending || state.target === null) {
        return false;
      }
      const target = state.target;
      emit({ ...state, pending: true });

      const run = async <TData = unknown>(
        action: (api: ApiFetchClient) => Promise<ApiFetchResult<TData>>,
        actionOptions: ApiActionOptions<TData>,
      ): Promise<boolean> => {
        const outcome = await executeApiAction(action, actionOptions, ports, tracker, client);
        return outcome.ok;
      };

      let succeeded = false;
      try {
        succeeded = await executor(target, run);
        return succeeded;
      } finally {
        emit({
          target: state.target,
          pending: false,
          open: succeeded ? false : state.open,
        });
      }
    },
  };
}

export interface UseConfirmActionResult<TTarget> {
  target: TTarget | null;
  open: boolean;
  pending: boolean;
  request: (target: TTarget) => void;
  setOpen: (nextOpen: boolean) => void;
  confirm: (executor: ConfirmActionExecutor<TTarget>) => Promise<boolean>;
}

/**
 * React hook wrapping `createConfirmActionController` with mounted-safe state updates, Sonner
 * toast notifications, and OpenAPI-typed TanStack Query invalidation.
 */
export function useConfirmAction<TTarget>(): UseConfirmActionResult<TTarget> {
  const queryClient = useQueryClient();
  const queryClientRef = useRef(queryClient);
  const mountedRef = useRef(true);
  const [state, setState] = useState<ConfirmActionState<TTarget>>({
    open: false,
    target: null,
    pending: false,
  });

  useEffect(() => {
    queryClientRef.current = queryClient;
  }, [queryClient]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const controllerRef = useRef<ConfirmActionController<TTarget> | null>(null);
  const getController = useCallback((): ConfirmActionController<TTarget> => {
    if (!controllerRef.current) {
      controllerRef.current = createConfirmActionController<TTarget>(
        {
          notifyError: (msg) => toast.error(msg),
          notifySuccess: (msg) => toast.success(msg),
          invalidateQueryKeys: async (keys) => {
            await invalidateQueryScope(queryClientRef.current, keys);
          },
          isMounted: () => mountedRef.current,
        },
        {
          onStateChange: (next) => {
            if (mountedRef.current) {
              setState(next);
            }
          },
        },
      );
    }
    return controllerRef.current;
  }, []);

  const request = useCallback(
    (target: TTarget) => {
      getController().request(target);
    },
    [getController],
  );

  const setOpen = useCallback(
    (nextOpen: boolean) => {
      getController().setOpen(nextOpen);
    },
    [getController],
  );

  const confirm = useCallback(
    (executor: ConfirmActionExecutor<TTarget>) => {
      return getController().confirm(executor);
    },
    [getController],
  );

  return {
    target: state.target,
    open: state.open,
    pending: state.pending,
    request,
    setOpen,
    confirm,
  };
}
