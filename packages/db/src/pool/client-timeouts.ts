import { AsyncLocalStorage } from "node:async_hooks";

import type { Pool, PoolClient } from "pg";

import {
  buildSetLocalTimeoutsSql,
  spliceSetLocalIntoTxBatch,
  stripInjectedSetResults,
} from "./batch-timeouts";
import {
  extractRawSqlText,
  rewriteQueryArgsSql,
  type PgSubmittableQuery,
  extractTrailingCallback,
  deliverSubmittableError,
  isSubmittable,
  isPromiseLike,
} from "./query-args";
import type { SessionTimeoutSettings } from "./timeouts";
import { analyzeSqlForTransaction } from "./transaction-plan";

const timeoutInitializedClients = new WeakSet<object>();
const timeoutWrappedClients = new WeakSet<object>();

interface ClientTimeoutState {
  pending: Promise<void>;
}

const clientTimeoutStates = new WeakMap<PoolClient, ClientTimeoutState>();

function getClientTransactionStatus(client: PoolClient): string | null {
  return (
    (
      client as PoolClient & {
        getTransactionStatus?: () => string | null;
      }
    ).getTransactionStatus?.() ?? null
  );
}

function isClientInTransaction(client: PoolClient): boolean {
  const status = getClientTransactionStatus(client);
  return status === "T" || status === "E";
}

function attachClientTransactionTimeouts(
  client: PoolClient,
  timeouts: SessionTimeoutSettings,
): void {
  if (timeoutWrappedClients.has(client)) {
    return;
  }
  timeoutWrappedClients.add(client);

  const rawQuery = client.query.bind(client) as (...args: unknown[]) => unknown;
  const setLocalSql = buildSetLocalTimeoutsSql(timeouts);
  const beginAndSetLocalSql = `BEGIN; ${setLocalSql}`;
  const state: ClientTimeoutState = {
    pending: Promise.resolve(),
  };
  clientTimeoutStates.set(client, state);

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = state.pending.then(fn, fn);
    state.pending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const executeQuery = async (queryArgs: unknown[]): Promise<unknown> => {
    const sqlText = extractRawSqlText(queryArgs[0]);
    const inTransaction = isClientInTransaction(client);
    const plan = sqlText !== null ? analyzeSqlForTransaction(sqlText, inTransaction) : null;

    if (plan === null || plan.kind === "passthrough") {
      return await (rawQuery(...queryArgs) as Promise<unknown>);
    }

    if (plan.kind === "begin-single") {
      const beginResult = await (rawQuery(...queryArgs) as Promise<unknown>);
      if (getClientTransactionStatus(client) === "T") {
        try {
          await (rawQuery(setLocalSql) as Promise<unknown>);
        } catch (error) {
          await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
          throw error;
        }
      }
      return beginResult;
    }

    if (plan.kind === "chain-single") {
      const chainResult = await (rawQuery(...queryArgs) as Promise<unknown>);
      if (getClientTransactionStatus(client) === "T") {
        await (rawQuery(setLocalSql) as Promise<unknown>);
      }
      return chainResult;
    }

    if (plan.kind === "tx-batch" && sqlText !== null) {
      const rewrittenSql = spliceSetLocalIntoTxBatch(
        sqlText,
        plan.splicePoints,
        plan.autocommitWraps,
        setLocalSql,
      );
      const effectiveArgs =
        rewrittenSql === sqlText ? queryArgs : rewriteQueryArgsSql(queryArgs, rewrittenSql);
      try {
        const batchResult = await (rawQuery(...effectiveArgs) as Promise<unknown>);
        if (plan.needsTrailingSetLocal && getClientTransactionStatus(client) === "T") {
          await (rawQuery(setLocalSql) as Promise<unknown>);
        }
        return stripInjectedSetResults(batchResult, plan.splicePoints, plan.autocommitWraps);
      } catch (error) {
        // Never roll back a caller-owned outer transaction on batch error (preserving SAVEPOINT
        // recovery). Only clean up when the caller started idle and either the batch itself was
        // self-contained or a leading synthetic autocommit wrapper timed out before user BEGIN.
        const errCode = (error as { code?: unknown } | null)?.code;
        if (
          !inTransaction &&
          (plan.endsInIdle || (plan.hasLeadingAutocommitWrap && errCode === "57014"))
        ) {
          await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
        }
        throw error;
      }
    }

    // Wrap standalone autocommit statements in a transaction-local `SET LOCAL` block so
    // timeouts hold deterministically on whichever PgBouncer transaction-pool backend handles
    // the query without ever polluting session-level GUCs for other pools.
    await (rawQuery(beginAndSetLocalSql) as Promise<unknown>);
    try {
      const result = await (rawQuery(...queryArgs) as Promise<unknown>);
      if (isClientInTransaction(client)) {
        await (rawQuery("COMMIT") as Promise<unknown>);
      }
      return result;
    } catch (error) {
      await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
      throw error;
    }
  };

  const executeSubmittable = async (
    submittable: PgSubmittableQuery,
    queryArgs: unknown[],
  ): Promise<void> => {
    const sqlText = extractRawSqlText(submittable);
    const inTransaction = isClientInTransaction(client);
    const plan = sqlText !== null ? analyzeSqlForTransaction(sqlText, inTransaction) : null;
    const shouldWrapAutocommit = plan?.kind === "autocommit";
    const isTxBatch = plan?.kind === "tx-batch" && sqlText !== null;
    const trailingCb = extractTrailingCallback(queryArgs);

    if (shouldWrapAutocommit) {
      try {
        await (rawQuery(beginAndSetLocalSql) as Promise<unknown>);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        if (trailingCb && !submittable.callback) {
          trailingCb(err);
        } else {
          deliverSubmittableError(submittable, err);
        }
        return;
      }
    }

    const originalText = submittable.text;
    if (
      isTxBatch &&
      (plan.splicePoints.length > 0 || plan.autocommitWraps.length > 0) &&
      typeof submittable.text === "string"
    ) {
      submittable.text = spliceSetLocalIntoTxBatch(
        submittable.text,
        plan.splicePoints,
        plan.autocommitWraps,
        setLocalSql,
      );
    }

    const origReady = submittable.handleReadyForQuery;
    const origError = submittable.handleError;
    const canInterceptHooks = typeof origReady === "function" && typeof origError === "function";

    const finalize = async (
      outcome:
        | { readonly ok: true; readonly con: unknown }
        | { readonly ok: false; readonly err: Error; readonly con: unknown },
    ): Promise<void> => {
      if (isTxBatch && typeof originalText === "string") {
        submittable.text = originalText;
      }

      if (outcome.ok) {
        if (isTxBatch && submittable._results !== undefined) {
          submittable._results = stripInjectedSetResults(
            submittable._results,
            plan.splicePoints,
            plan.autocommitWraps,
          );
        }
        if (
          (plan?.kind === "begin-single" ||
            plan?.kind === "chain-single" ||
            (isTxBatch && plan.needsTrailingSetLocal)) &&
          getClientTransactionStatus(client) === "T"
        ) {
          try {
            await (rawQuery(setLocalSql) as Promise<unknown>);
          } catch (error) {
            if (plan?.kind === "begin-single") {
              await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
            }
            if (canInterceptHooks) {
              origError.call(
                submittable,
                error instanceof Error ? error : new Error(String(error)),
                outcome.con,
              );
            } else {
              deliverSubmittableError(submittable, error);
            }
            return;
          }
        } else if (shouldWrapAutocommit && isClientInTransaction(client)) {
          try {
            await (rawQuery("COMMIT") as Promise<unknown>);
          } catch (error) {
            if (isClientInTransaction(client)) {
              await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
            }
            if (canInterceptHooks) {
              origError.call(
                submittable,
                error instanceof Error ? error : new Error(String(error)),
                outcome.con,
              );
            } else {
              deliverSubmittableError(submittable, error);
            }
            return;
          }
        }

        if (canInterceptHooks) {
          origReady.call(submittable, outcome.con);
        }
        return;
      }

      const errCode = (outcome.err as Error & { code?: unknown }).code;
      if (
        isTxBatch &&
        !inTransaction &&
        (plan.endsInIdle || (plan.hasLeadingAutocommitWrap && errCode === "57014"))
      ) {
        await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
      } else if (shouldWrapAutocommit) {
        await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
      }

      if (canInterceptHooks) {
        origError.call(submittable, outcome.err, outcome.con);
      }
    };

    if (canInterceptHooks) {
      const outcome = await new Promise<
        | { readonly ok: true; readonly con: unknown }
        | { readonly ok: false; readonly err: Error; readonly con: unknown }
      >((resolve) => {
        let settled = false;
        const restore = () => {
          submittable.handleReadyForQuery = origReady;
          submittable.handleError = origError;
        };
        submittable.handleReadyForQuery = (con: unknown) => {
          if (settled) return;
          settled = true;
          restore();
          resolve({ ok: true, con });
        };
        submittable.handleError = (err: Error, con?: unknown) => {
          if (settled) return;
          settled = true;
          restore();
          resolve({ ok: false, err, con });
        };
        try {
          rawQuery(...queryArgs);
        } catch (error) {
          if (!settled) {
            settled = true;
            restore();
            resolve({
              ok: false,
              err: error instanceof Error ? error : new Error(String(error)),
              con: undefined,
            });
          }
        }
      });
      await finalize(outcome);
      return;
    }

    // Fallback for custom non-pg.Query submittables (e.g. pg-cursor / pg-query-stream)
    await new Promise<void>((resolve) => {
      if (typeof submittable.once !== "function") {
        rawQuery(...queryArgs);
        resolve();
        return;
      }
      let settled = false;
      const onEnd = () => {
        if (settled) return;
        settled = true;
        void finalize({ ok: true, con: undefined }).finally(resolve);
      };
      const onErr = (err: unknown) => {
        if (settled) return;
        settled = true;
        void finalize({
          ok: false,
          err: err instanceof Error ? err : new Error(String(err)),
          con: undefined,
        }).finally(resolve);
      };
      submittable.once("end", onEnd);
      submittable.once("error", onErr);
      rawQuery(...queryArgs);
    });
  };

  (client as unknown as { query: (...args: unknown[]) => unknown }).query =
    function timeoutAwareClientQuery(...args: unknown[]) {
      if (isSubmittable(args[0])) {
        const submittable = args[0] as PgSubmittableQuery;
        const boundArgs = args.map((arg, idx) =>
          idx > 0 && typeof arg === "function"
            ? AsyncLocalStorage.bind(arg as (...cbArgs: unknown[]) => unknown)
            : arg,
        );
        void enqueue(() => executeSubmittable(submittable, boundArgs));
        return submittable;
      }

      const lastArg = args.at(-1);
      if (typeof lastArg === "function") {
        const callback = lastArg as (...cbArgs: unknown[]) => unknown;
        const wrappedCallback = AsyncLocalStorage.bind(callback);
        const queryArgsWithoutCb = args.slice(0, -1);
        void enqueue(() => executeQuery(queryArgsWithoutCb)).then(
          (res) => wrappedCallback(undefined, res),
          (err: unknown) => wrappedCallback(err, undefined),
        );
        return undefined;
      }

      return enqueue(() => executeQuery(args));
    };
}

/**
 * Applies `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout` via
 * transaction-local `SET LOCAL` instead of PostgreSQL StartupMessage parameters or session-level
 * `set_config(..., false)`. This works seamlessly through PgBouncer `pool_mode = transaction`
 * (`ignore_startup_parameters = extra_float_digits`), guarantees every autocommit query and
 * explicit transaction enforces its own pool's timeouts across backend switches, and never leaks
 * GUC values onto shared backends.
 */
export function attachSessionTimeoutGuard(pool: Pool, timeouts: SessionTimeoutSettings): void {
  const originalPoolConnect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;

  const ensureWrapped = (client: PoolClient): void => {
    if (!timeoutInitializedClients.has(client)) {
      timeoutInitializedClients.add(client);
      attachClientTransactionTimeouts(client, timeouts);
    }
  };

  (pool as unknown as { connect: (...args: unknown[]) => unknown }).connect =
    function timeoutAwarePoolConnect(...args: unknown[]) {
      const callback =
        typeof args[0] === "function" ? (args[0] as (...cbArgs: unknown[]) => void) : null;
      if (callback) {
        const snapshot = AsyncLocalStorage.snapshot();
        return originalPoolConnect(
          (
            err: unknown,
            client: PoolClient | undefined,
            done: ((releaseErr?: unknown) => void) | undefined,
          ) => {
            if (!err && client) {
              ensureWrapped(client);
            }
            snapshot(() => callback(err, client, done));
          },
        );
      }

      const result = originalPoolConnect(...args);
      if (isPromiseLike(result)) {
        return result.then((client) => {
          if (client && typeof client === "object") {
            ensureWrapped(client as PoolClient);
          }
          return client;
        });
      }
      return result;
    };
}
