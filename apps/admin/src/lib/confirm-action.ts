import { useCallback, useRef, useState } from "react";

import {
  type ApiActionOptions,
  type ApiActionPorts,
  type ApiFetchClient,
  type ApiFetchResult,
  createIdempotencyKeyTracker,
  createIdempotentApiClient,
  executeApiAction,
  type IdempotencyKeyTracker,
  useApiAction,
} from "./api-action";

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
 * React hook pairing `useApiAction` (intent-scoped `Idempotency-Key` + toasts + query invalidation)
 * with confirm-dialog lifecycle invariants (pending close-lock, double-confirm guard, close on 2xx only).
 */
export function useConfirmAction<TTarget>(): UseConfirmActionResult<TTarget> {
  const action = useApiAction();
  const [target, setTarget] = useState<TTarget | null>(null);
  const [open, setOpenState] = useState(false);
  const pendingRef = useRef(false);

  const request = useCallback((nextTarget: TTarget) => {
    if (pendingRef.current) return;
    setTarget(nextTarget);
    setOpenState(true);
  }, []);

  const setOpen = useCallback((nextOpen: boolean) => {
    if (!nextOpen && pendingRef.current) return;
    setOpenState(nextOpen);
  }, []);

  const confirm = useCallback(
    async (executor: ConfirmActionExecutor<TTarget>): Promise<boolean> => {
      if (pendingRef.current || target === null) {
        return false;
      }
      pendingRef.current = true;
      try {
        const ok = await executor(target, action.run);
        if (ok) {
          setOpenState(false);
        }
        return ok;
      } finally {
        pendingRef.current = false;
      }
    },
    [action.run, target],
  );

  return {
    target,
    open,
    pending: action.pending,
    request,
    setOpen,
    confirm,
  };
}
