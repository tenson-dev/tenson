import { AsyncLocalStorage } from "node:async_hooks";

import type { Pool, PoolClient } from "pg";

import { isSubmittable, isPromiseLike } from "./query-args";

export const DEFAULT_SLOW_QUERY_SQL_MAX_LENGTH = 2_000;

export interface SlowQueryEvent {
  readonly durationMs: number;
  readonly thresholdMs: number;
  readonly sql: string;
}

const poolQueryScope = new AsyncLocalStorage<boolean>();
const instrumentedClients = new WeakSet<object>();

export function truncateSqlForLog(
  sqlText: string,
  maxLength = DEFAULT_SLOW_QUERY_SQL_MAX_LENGTH,
): string {
  if (maxLength <= 0 || sqlText.length <= maxLength) {
    return sqlText;
  }
  const omitted = sqlText.length - maxLength;
  return `${sqlText.slice(0, maxLength)}... [truncated ${omitted} chars]`;
}

function extractSqlText(firstArg: unknown, maxLength: number): string {
  let raw = "[unknown sql]";
  if (typeof firstArg === "string") {
    raw = firstArg;
  } else if (
    firstArg &&
    typeof firstArg === "object" &&
    "text" in firstArg &&
    typeof (firstArg as { text?: unknown }).text === "string"
  ) {
    raw = (firstArg as { text: string }).text;
  }
  return truncateSqlForLog(raw, maxLength);
}

function isEventEmitterLike(value: unknown): value is {
  once: (event: string, listener: () => void) => unknown;
} {
  return Boolean(value) && typeof (value as { once?: unknown }).once === "function";
}

function executeWithSlowQueryTiming(
  target: object,
  originalQuery: (...args: unknown[]) => unknown,
  args: unknown[],
  thresholdMs: number,
  maxSqlLength: number,
  onSlowQuery: (event: SlowQueryEvent) => void,
): unknown {
  const sql = extractSqlText(args[0], maxSqlLength);
  const startNs = process.hrtime.bigint();
  let reported = false;

  const reportIfSlow = () => {
    if (reported) return;
    reported = true;
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    if (durationMs >= thresholdMs) {
      try {
        onSlowQuery({
          durationMs: Math.round(durationMs * 100) / 100,
          thresholdMs,
          sql,
        });
      } catch {
        // Never disrupt DB queries if slow-query reporting throws.
      }
    }
  };

  const lastArg = args.at(-1);
  if (typeof lastArg === "function") {
    const callback = lastArg as (...cbArgs: unknown[]) => unknown;
    // A reused socket can complete this query in the context that opened the connection.
    const wrappedCallback = AsyncLocalStorage.bind(function wrappedQueryCallback(
      this: unknown,
      ...cbArgs: unknown[]
    ) {
      reportIfSlow();
      return callback.apply(this, cbArgs);
    });
    try {
      return originalQuery.apply(target, args.with(-1, wrappedCallback));
    } catch (error) {
      reportIfSlow();
      throw error;
    }
  }

  let result: unknown;
  try {
    result = originalQuery.apply(target, args);
  } catch (error) {
    reportIfSlow();
    throw error;
  }

  if (isSubmittable(args[0]) && isEventEmitterLike(result)) {
    const report = AsyncLocalStorage.bind(reportIfSlow);
    result.once("end", report);
    result.once("error", report);
    return result;
  }

  if (isPromiseLike(result)) {
    return result.then(
      (resolved) => {
        reportIfSlow();
        return resolved;
      },
      (error: unknown) => {
        reportIfSlow();
        throw error;
      },
    );
  }

  reportIfSlow();
  return result;
}

function instrumentPoolClient(
  client: PoolClient,
  thresholdMs: number,
  maxSqlLength: number,
  onSlowQuery: (event: SlowQueryEvent) => void,
): void {
  if (instrumentedClients.has(client)) {
    return;
  }
  instrumentedClients.add(client);

  const originalClientQuery = client.query.bind(client) as (...args: unknown[]) => unknown;
  (client as unknown as { query: (...args: unknown[]) => unknown }).query =
    function wrappedClientQuery(...args: unknown[]) {
      if (poolQueryScope.getStore() === true) {
        return originalClientQuery(...args);
      }
      return executeWithSlowQueryTiming(
        client,
        originalClientQuery,
        args,
        thresholdMs,
        maxSqlLength,
        onSlowQuery,
      );
    };
}

export function attachSlowQueryHook(
  pool: Pool,
  thresholdMs: number,
  maxSqlLength: number,
  onSlowQuery: (event: SlowQueryEvent) => void,
): void {
  const originalPoolConnect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  const originalPoolQuery = pool.query.bind(pool) as (...args: unknown[]) => unknown;

  (pool as unknown as { connect: (...args: unknown[]) => unknown }).connect =
    function wrappedPoolConnect(...args: unknown[]) {
      const callback =
        typeof args[0] === "function" ? (args[0] as (...cbArgs: unknown[]) => void) : null;
      if (callback) {
        const snapshot = AsyncLocalStorage.snapshot();
        return originalPoolConnect(
          (err: unknown, client: PoolClient | undefined, done: unknown) => {
            if (!err && client) {
              instrumentPoolClient(client, thresholdMs, maxSqlLength, onSlowQuery);
            }
            snapshot(() => callback(err, client, done));
          },
        );
      }

      const result = originalPoolConnect(...args);
      if (isPromiseLike(result)) {
        return result.then((client) => {
          if (client && typeof client === "object") {
            instrumentPoolClient(client as PoolClient, thresholdMs, maxSqlLength, onSlowQuery);
          }
          return client;
        });
      }
      return result;
    };

  // Suppress duplicate timing only while pg dispatches to its client. Queries started by
  // the caller's completion callback are independent and must be timed again.
  const dispatch = (...args: unknown[]) => poolQueryScope.run(true, originalPoolQuery, ...args);
  (pool as unknown as { query: (...args: unknown[]) => unknown }).query = function wrappedPoolQuery(
    ...args: unknown[]
  ) {
    return executeWithSlowQueryTiming(pool, dispatch, args, thresholdMs, maxSqlLength, onSlowQuery);
  };
}
