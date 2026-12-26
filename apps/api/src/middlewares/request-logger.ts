import { pinoLogger } from "hono-pino";
import { createMiddleware } from "hono/factory";
import type { Logger } from "pino";

import type { AppBindings } from "../lib/http/openapi";
import { logger as defaultLogger, runWithRequestLogContext } from "../lib/infra/observability";

export interface RequestLoggerMiddlewareOptions {
  readonly logger?: Logger;
}

export function requestLoggerMiddleware(options: RequestLoggerMiddlewareOptions = {}) {
  const log = options.logger ?? defaultLogger;
  const honoPinoMiddleware = pinoLogger({
    pino: log,
    nodeRuntime: true,
    http: {
      referRequestIdKey: "requestId",
      responseTime: false,
      onReqBindings: (c) => ({
        method: c.req.method,
        path: c.req.path,
      }),
      onResBindings: (c) => {
        const startedNs = (c.get as (key: string) => unknown)("requestStartedNs");
        const durationMs =
          typeof startedNs === "bigint"
            ? Math.round((Number(process.hrtime.bigint() - startedNs) / 1_000_000) * 100) / 100
            : 0;
        return {
          status: c.res?.status ?? 500,
          durationMs,
        };
      },
      onResLevel: (c) => {
        const status = c.res?.status ?? 500;
        if (status >= 500) return "error";
        if (status >= 400) return "warn";
        return "info";
      },
      onResMessage: () => "HTTP request completed",
    },
  });

  return createMiddleware<AppBindings>(async (c, next) => {
    const requestId = c.get("requestId");
    c.set("requestStartedNs", process.hrtime.bigint());

    await runWithRequestLogContext(
      {
        requestId,
        userId: null,
        impersonatedBy: null,
      },
      () => honoPinoMiddleware(c as never, next),
    );
  });
}
