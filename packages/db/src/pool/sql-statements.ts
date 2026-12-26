interface TopLevelSqlStatement {
  readonly start: number;
  readonly end: number;
  readonly trimmed: string;
}

function isPgIdentStart(ch: string): boolean {
  return /[A-Za-z_\u0080-\uFFFF]/u.test(ch);
}

function isPgIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$\u0080-\uFFFF]/u.test(ch);
}

function isPgDollarTagPart(ch: string): boolean {
  return /[A-Za-z0-9_\u0080-\uFFFF]/u.test(ch);
}

function matchDollarQuoteTag(sql: string, index: number): string | null {
  if (sql[index] !== "$") return null;
  let end = index + 1;
  while (end < sql.length) {
    const ch = sql[end]!;
    if (ch === "$") {
      return sql.slice(index, end + 1);
    }
    if (!isPgDollarTagPart(ch) || (end === index + 1 && /[0-9]/u.test(ch))) {
      return null;
    }
    end += 1;
  }
  return null;
}

function stripLeadingSqlComments(sql: string): string {
  let i = 0;
  const len = sql.length;
  while (i < len) {
    const ch = sql[i]!;
    if (/\s/u.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < len && sql[i] !== "\n") {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }
    break;
  }
  return sql.slice(i).trim();
}

export function splitTopLevelSqlStatements(sql: string): TopLevelSqlStatement[] {
  const statements: TopLevelSqlStatement[] = [];
  let stmtStart = 0;
  let i = 0;
  const len = sql.length;

  const pushSlice = (end: number) => {
    const trimmed = stripLeadingSqlComments(sql.slice(stmtStart, end));
    if (trimmed.length > 0) {
      statements.push({ start: stmtStart, end, trimmed });
    }
  };

  while (i < len) {
    const ch = sql[i]!;
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < len && sql[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }
    if (ch === "'") {
      const prev = i > 0 ? sql[i - 1] : "";
      const isEscapeString = (prev === "e" || prev === "E") && (i < 2 || !/\w/u.test(sql[i - 2]!));
      i += 1;
      while (i < len) {
        if (isEscapeString && sql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < len) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (isPgIdentStart(ch)) {
      if ((ch === "e" || ch === "E") && sql[i + 1] === "'") {
        i += 1;
        continue;
      }
      i += 1;
      while (i < len && isPgIdentPart(sql[i]!)) {
        i += 1;
      }
      continue;
    }
    if (ch === "$") {
      const tag = matchDollarQuoteTag(sql, i);
      if (tag) {
        i += tag.length;
        const closeIdx = sql.indexOf(tag, i);
        i = closeIdx === -1 ? len : closeIdx + tag.length;
        continue;
      }
    }
    if (ch === ";") {
      pushSlice(i);
      i += 1;
      stmtStart = i;
      continue;
    }
    i += 1;
  }

  pushSlice(len);
  return statements;
}

/**
 * Strips SQL comments (`-- ...`, nested `/* ... *\/`) and quoted literals/identifiers
 * (`'...'`, `E'...'`, `"..."`, `$tag$...$tag$`) into single spaces so statement classification
 * inspects real SQL keywords rather than comments or string literal payloads.
 */
export function extractSqlKeywordStream(sql: string): string {
  let out = "";
  let i = 0;
  const len = sql.length;

  const appendSpace = () => {
    if (out.length > 0 && !out.endsWith(" ")) {
      out += " ";
    }
  };

  while (i < len) {
    const ch = sql[i]!;
    if (/\s/u.test(ch)) {
      appendSpace();
      i += 1;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      appendSpace();
      i += 2;
      while (i < len && sql[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      appendSpace();
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }
    if (ch === "'") {
      const prev = i > 0 ? sql[i - 1] : "";
      const isEscapeString = (prev === "e" || prev === "E") && (i < 2 || !/\w/u.test(sql[i - 2]!));
      appendSpace();
      i += 1;
      while (i < len) {
        if (isEscapeString && sql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '"') {
      appendSpace();
      i += 1;
      while (i < len) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (isPgIdentStart(ch)) {
      if ((ch === "e" || ch === "E") && sql[i + 1] === "'") {
        i += 1;
        continue;
      }
      const start = i;
      i += 1;
      while (i < len && isPgIdentPart(sql[i]!)) {
        i += 1;
      }
      out += sql.slice(start, i);
      continue;
    }
    if (ch === "$") {
      const tag = matchDollarQuoteTag(sql, i);
      if (tag) {
        appendSpace();
        i += tag.length;
        const closeIdx = sql.indexOf(tag, i);
        i = closeIdx === -1 ? len : closeIdx + tag.length;
        continue;
      }
    }
    out += ch;
    i += 1;
  }

  return out.trim();
}
