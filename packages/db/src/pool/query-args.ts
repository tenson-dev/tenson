export function isSubmittable(arg: unknown): arg is {
  submit: unknown;
  once?: (event: string, listener: () => void) => unknown;
} {
  return (
    Boolean(arg) &&
    typeof arg === "object" &&
    typeof (arg as { submit?: unknown }).submit === "function"
  );
}

export function isPromiseLike(value: unknown): value is Promise<unknown> {
  return Boolean(value) && typeof (value as { then?: unknown }).then === "function";
}

export function extractRawSqlText(firstArg: unknown): string | null {
  if (typeof firstArg === "string") {
    return firstArg;
  }
  if (
    firstArg &&
    typeof firstArg === "object" &&
    "text" in firstArg &&
    typeof (firstArg as { text?: unknown }).text === "string"
  ) {
    return (firstArg as { text: string }).text;
  }
  return null;
}

export function rewriteQueryArgsSql(queryArgs: unknown[], rewrittenSql: string): unknown[] {
  const first = queryArgs[0];
  if (typeof first === "string") {
    return [rewrittenSql, ...queryArgs.slice(1)];
  }
  if (first && typeof first === "object" && "text" in first) {
    return [{ ...(first as Record<string, unknown>), text: rewrittenSql }, ...queryArgs.slice(1)];
  }
  return queryArgs;
}

export interface PgSubmittableQuery {
  submit: unknown;
  text?: string;
  callback?: ((err: Error | null, result?: unknown) => void) | null;
  _results?: unknown;
  handleReadyForQuery?: (con: unknown) => unknown;
  handleError?: (err: Error, con?: unknown) => unknown;
  emit?: (event: string, ...args: unknown[]) => boolean;
  once?: (event: string, listener: (...args: unknown[]) => void) => unknown;
}

export function deliverSubmittableError(target: PgSubmittableQuery, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  if (typeof target.handleError === "function") {
    target.handleError(err);
  } else if (typeof target.callback === "function") {
    target.callback(err);
  } else if (typeof target.emit === "function") {
    target.emit("error", err);
  }
}

export function extractTrailingCallback(
  queryArgs: unknown[],
): ((err: Error | null, result?: unknown) => void) | undefined {
  if (queryArgs.length >= 2 && typeof queryArgs[1] === "function") {
    return queryArgs[1] as (err: Error | null, result?: unknown) => void;
  }
  if (queryArgs.length >= 3 && typeof queryArgs[2] === "function") {
    return queryArgs[2] as (err: Error | null, result?: unknown) => void;
  }
  return undefined;
}
