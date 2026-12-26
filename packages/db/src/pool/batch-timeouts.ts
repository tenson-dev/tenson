import type { SessionTimeoutSettings } from "./timeouts";
import type { BatchSplicePoint, AutocommitRunWrap } from "./transaction-plan";

export function buildSetLocalTimeoutsSql(timeouts: SessionTimeoutSettings): string {
  return (
    `SET LOCAL statement_timeout = '${timeouts.statementTimeoutMs}ms'; ` +
    `SET LOCAL lock_timeout = '${timeouts.lockTimeoutMs}ms'; ` +
    `SET LOCAL idle_in_transaction_session_timeout = '${timeouts.idleInTransactionTimeoutMs}ms'`
  );
}

const INJECTED_SET_LOCAL_COUNT = 3;
const INJECTED_WRAP_PREFIX_COUNT = 1 + INJECTED_SET_LOCAL_COUNT;
const INJECTED_WRAP_SUFFIX_COUNT = 1;

export function spliceSetLocalIntoTxBatch(
  sql: string,
  splicePoints: readonly BatchSplicePoint[],
  autocommitWraps: readonly AutocommitRunWrap[],
  setLocalSql: string,
): string {
  if (splicePoints.length === 0 && autocommitWraps.length === 0) {
    return sql;
  }
  interface EditOp {
    readonly offset: number;
    readonly endOffset: number;
    readonly priority: number;
    readonly replacement: string;
  }
  const ops: EditOp[] = [];
  for (const point of splicePoints) {
    const afterSemicolon = sql[point.offset] === ";" ? point.offset + 1 : point.offset;
    ops.push({
      offset: point.offset,
      endOffset: afterSemicolon,
      priority: 1,
      replacement: `; ${setLocalSql}; `,
    });
  }
  for (const wrap of autocommitWraps) {
    ops.push({
      offset: wrap.startOffset,
      endOffset: wrap.startOffset,
      priority: 2,
      replacement: `BEGIN; ${setLocalSql}; `,
    });
    if (wrap.emitCommit) {
      const afterSemicolon = sql[wrap.endOffset] === ";" ? wrap.endOffset + 1 : wrap.endOffset;
      const trailingSemicolon = afterSemicolon > wrap.endOffset ? "; " : "";
      ops.push({
        offset: wrap.endOffset,
        endOffset: afterSemicolon,
        priority: 0,
        replacement: `; COMMIT${trailingSemicolon}`,
      });
    }
  }
  ops.sort((a, b) => b.offset - a.offset || b.priority - a.priority);
  let rewritten = sql;
  for (const op of ops) {
    rewritten = `${rewritten.slice(0, op.offset)}${op.replacement}${rewritten.slice(op.endOffset)}`;
  }
  return rewritten;
}

export function stripInjectedSetResults(
  result: unknown,
  splicePoints: readonly BatchSplicePoint[],
  autocommitWraps: readonly AutocommitRunWrap[],
): unknown {
  if ((splicePoints.length === 0 && autocommitWraps.length === 0) || !Array.isArray(result)) {
    return result;
  }
  const splicedAfter = new Set(splicePoints.map((point) => point.afterStatementIndex));
  const wrapStarts = new Set(autocommitWraps.map((wrap) => wrap.startIndex));
  const wrapCommitEnds = new Set(
    autocommitWraps.filter((wrap) => wrap.emitCommit).map((wrap) => wrap.endIndex),
  );

  const filtered: unknown[] = [];
  let originalIndex = 0;
  let resultIndex = 0;
  while (resultIndex < result.length) {
    if (wrapStarts.has(originalIndex)) {
      const prefixSlice = result.slice(resultIndex, resultIndex + INJECTED_WRAP_PREFIX_COUNT);
      const validPrefix =
        prefixSlice.length === INJECTED_WRAP_PREFIX_COUNT &&
        (prefixSlice[0] as { command?: unknown } | undefined)?.command === "BEGIN" &&
        prefixSlice
          .slice(1)
          .every((entry) => Boolean(entry) && (entry as { command?: unknown }).command === "SET");
      if (!validPrefix) {
        return result;
      }
      resultIndex += INJECTED_WRAP_PREFIX_COUNT;
    }

    if (resultIndex >= result.length) {
      return result;
    }
    filtered.push(result[resultIndex]);
    resultIndex += 1;

    if (wrapCommitEnds.has(originalIndex)) {
      const commitEntry = result[resultIndex] as { command?: unknown } | undefined;
      if (commitEntry?.command !== "COMMIT") {
        return result;
      }
      resultIndex += INJECTED_WRAP_SUFFIX_COUNT;
    }

    if (splicedAfter.has(originalIndex)) {
      const injectedSlice = result.slice(resultIndex, resultIndex + INJECTED_SET_LOCAL_COUNT);
      const allSets =
        injectedSlice.length === INJECTED_SET_LOCAL_COUNT &&
        injectedSlice.every(
          (entry) => Boolean(entry) && (entry as { command?: unknown }).command === "SET",
        );
      if (!allSets) {
        return result;
      }
      resultIndex += INJECTED_SET_LOCAL_COUNT;
    }
    originalIndex += 1;
  }
  return filtered;
}
