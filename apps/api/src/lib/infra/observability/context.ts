import { AsyncLocalStorage } from "node:async_hooks";

import { isSpanContextValid, trace } from "@opentelemetry/api";

export interface RequestLogContext {
  requestId: string;
  userId?: string | null;
  impersonatedBy?: string | null;
}

export interface ActiveCorrelationContext {
  readonly requestId?: string;
  readonly userId?: string | null;
  readonly impersonatedBy?: string | null;
  readonly traceId?: string;
  readonly spanId?: string;
}

const requestLogContextStorage = new AsyncLocalStorage<RequestLogContext>();

export function runWithRequestLogContext<T>(ctx: RequestLogContext, fn: () => T): T {
  return requestLogContextStorage.run({ ...ctx }, fn);
}

export function getRequestLogContext(): RequestLogContext | undefined {
  return requestLogContextStorage.getStore();
}

export function setRequestLogActor(actor: {
  userId?: string | null;
  impersonatedBy?: string | null;
}): void {
  const store = requestLogContextStorage.getStore();
  if (!store) return;
  if (actor.userId !== undefined) {
    store.userId = actor.userId;
  }
  if (actor.impersonatedBy !== undefined) {
    store.impersonatedBy = actor.impersonatedBy;
  }
}

export function getActiveCorrelationContext(): ActiveCorrelationContext {
  const ctx = requestLogContextStorage.getStore();
  const spanContext = trace.getActiveSpan()?.spanContext();
  const hasValidSpan = Boolean(spanContext && isSpanContextValid(spanContext));

  return {
    ...(ctx
      ? {
          requestId: ctx.requestId,
          userId: ctx.userId ?? null,
          impersonatedBy: ctx.impersonatedBy ?? null,
        }
      : {}),
    ...(hasValidSpan && spanContext
      ? {
          traceId: spanContext.traceId,
          spanId: spanContext.spanId,
        }
      : {}),
  };
}
