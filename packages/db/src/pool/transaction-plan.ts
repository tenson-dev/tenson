import { splitTopLevelSqlStatements, extractSqlKeywordStream } from "./sql-statements";

const BEGIN_STATEMENT_RE = /^(?:begin|start\s+transaction)\b/iu;
const CHAIN_TRANSACTION_RE = /^(?:commit|end|rollback|abort)\b.*\band\s+chain\b/iu;
const END_TRANSACTION_RE =
  /^(?:commit|end|abort)\b|^rollback\b(?!\s+(?:work\s+|transaction\s+)?to\b)/iu;
const NON_TRANSACTIONAL_STATEMENT_RE =
  /^(?:create\s+(?:unique\s+)?index\s+concurrently|drop\s+index\s+concurrently)\b|^reindex\b|^(?:vacuum|discard|create\s+database|drop\s+database|create\s+tablespace|drop\s+tablespace|create\s+subscription|drop\s+subscription|alter\s+system|prepare\s+transaction|commit\s+prepared|rollback\s+prepared|set\s+(?!local\b)|reset\b)\b/iu;

export interface BatchSplicePoint {
  readonly afterStatementIndex: number;
  readonly offset: number;
}

export interface AutocommitRunWrap {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly emitCommit: boolean;
}

type TransactionSqlPlan =
  | { readonly kind: "passthrough" }
  | { readonly kind: "begin-single" }
  | { readonly kind: "chain-single" }
  | {
      readonly kind: "tx-batch";
      readonly splicePoints: readonly BatchSplicePoint[];
      readonly autocommitWraps: readonly AutocommitRunWrap[];
      readonly needsTrailingSetLocal: boolean;
      readonly endsInIdle: boolean;
      readonly hasLeadingAutocommitWrap: boolean;
    }
  | { readonly kind: "autocommit" };

export function analyzeSqlForTransaction(sql: string, currentlyInTx: boolean): TransactionSqlPlan {
  const statements = splitTopLevelSqlStatements(sql);
  if (statements.length === 0) {
    return { kind: "passthrough" };
  }
  const keywordStatements = statements
    .map((stmt) => ({
      ...stmt,
      keywords: extractSqlKeywordStream(sql.slice(stmt.start, stmt.end)),
    }))
    .filter((stmt) => stmt.keywords.length > 0);
  if (keywordStatements.length === 0) {
    return { kind: "passthrough" };
  }

  const isBegin = (kw: string) => BEGIN_STATEMENT_RE.test(kw);
  const isChainEnd = (kw: string) => CHAIN_TRANSACTION_RE.test(kw);
  const isPlainEnd = (kw: string) => END_TRANSACTION_RE.test(kw) && !isChainEnd(kw);
  const isNonTx = (kw: string) => NON_TRANSACTIONAL_STATEMENT_RE.test(kw);
  const hasTxControl = keywordStatements.some(
    (stmt) => isBegin(stmt.keywords) || isChainEnd(stmt.keywords) || isPlainEnd(stmt.keywords),
  );

  if (!hasTxControl) {
    if (currentlyInTx || keywordStatements.some((stmt) => isNonTx(stmt.keywords))) {
      return { kind: "passthrough" };
    }
    return { kind: "autocommit" };
  }

  if (keywordStatements.length === 1) {
    const only = keywordStatements[0]!;
    if (isBegin(only.keywords)) {
      return currentlyInTx ? { kind: "passthrough" } : { kind: "begin-single" };
    }
    if (isChainEnd(only.keywords)) {
      return { kind: "chain-single" };
    }
    return { kind: "passthrough" };
  }

  const splicePoints: BatchSplicePoint[] = [];
  const autocommitWraps: AutocommitRunWrap[] = [];
  let needsTrailingSetLocal = false;
  let txActive = currentlyInTx;
  let runStartIndex: number | null = null;

  const flushAutocommitRun = (endIndex: number, emitCommit: boolean) => {
    if (runStartIndex === null) return;
    autocommitWraps.push({
      startIndex: runStartIndex,
      endIndex,
      startOffset: keywordStatements[runStartIndex]!.start,
      endOffset: keywordStatements[endIndex]!.end,
      emitCommit,
    });
    runStartIndex = null;
  };

  for (let i = 0; i < keywordStatements.length; i += 1) {
    const stmt = keywordStatements[i]!;
    const hasFollowing = i < keywordStatements.length - 1;
    if (isBegin(stmt.keywords)) {
      const hadLeadingRun = runStartIndex !== null;
      flushAutocommitRun(i - 1, false);
      if (hadLeadingRun) {
        // The leading synthetic `BEGIN; SET LOCAL ...` already opened the same transaction
        // block that PostgreSQL's implicit multi-statement transaction promotes at `BEGIN`,
        // so we neither commit before `BEGIN` nor re-inject `SET LOCAL` after it.
        txActive = true;
      } else if (!txActive) {
        txActive = true;
        if (hasFollowing) {
          splicePoints.push({ afterStatementIndex: i, offset: stmt.end });
        } else {
          needsTrailingSetLocal = true;
        }
      }
      continue;
    }
    if (isChainEnd(stmt.keywords)) {
      flushAutocommitRun(i - 1, false);
      txActive = true;
      if (hasFollowing) {
        splicePoints.push({ afterStatementIndex: i, offset: stmt.end });
      } else {
        needsTrailingSetLocal = true;
      }
      continue;
    }
    if (isPlainEnd(stmt.keywords)) {
      flushAutocommitRun(i - 1, false);
      txActive = false;
      continue;
    }
    if (!txActive && !isNonTx(stmt.keywords)) {
      if (runStartIndex === null) {
        runStartIndex = i;
      }
    } else {
      flushAutocommitRun(i - 1, false);
    }
  }
  flushAutocommitRun(keywordStatements.length - 1, true);

  return {
    kind: "tx-batch",
    splicePoints,
    autocommitWraps,
    needsTrailingSetLocal,
    endsInIdle: !txActive,
    hasLeadingAutocommitWrap: autocommitWraps.some((wrap) => wrap.startIndex === 0),
  };
}
