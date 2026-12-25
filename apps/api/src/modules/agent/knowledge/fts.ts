import { schema, type Database } from "@tenson/db";
import { sql } from "drizzle-orm";

const { agentKnowledgeChunks: chunks } = schema;
export type KnowledgeFts =
  | { engine: "builtin" | "pg_bigm" | "pgroonga" }
  | { engine: "regconfig"; config: string };

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]/u;
export function tokenize(text: string) {
  const words: string[] = [];
  const grams: string[] = [];
  let word = "";
  let previous = "";
  let single = false;
  for (const ch of text.normalize("NFKC").toLowerCase() + " ") {
    // Marks left after normalization can split a tsquery operand. Apply the
    // same folding to indexed text and queries, including marks from case folding.
    if (/\p{M}/u.test(ch)) continue;
    const alphanumeric = /[\p{L}\p{N}]/u.test(ch);
    if (alphanumeric && cjk.test(ch)) {
      if (previous) grams.push(previous + ch);
      single = !previous;
      previous = ch;
    } else {
      if (single) grams.push(previous);
      previous = "";
      single = false;
      if (alphanumeric) {
        word += ch;
        continue;
      }
    }
    // PostgreSQL rejects tsquery operands of 2 KiB or more.
    if (word && Buffer.byteLength(word) < 2048) words.push(word);
    word = "";
  }
  return { words, grams };
}

export function searchVector(content: string, fts: KnowledgeFts = { engine: "builtin" }) {
  if (fts.engine === "regconfig") return sql`to_tsvector(${fts.config}::regconfig, ${content})`;
  if (fts.engine !== "builtin") return null;
  const { words, grams } = tokenize(content);
  return sql`to_tsvector('simple', ${[...words, ...grams].join(" ")})`;
}

export function lexicalQuery(query: string, fts: KnowledgeFts = { engine: "builtin" }) {
  if (fts.engine === "pg_bigm")
    return {
      predicate: sql`${chunks.content} =% ${query}`,
      score: sql`bigm_similarity(${chunks.content}, ${query})`,
    };
  if (fts.engine === "pgroonga")
    return {
      predicate: sql`${chunks.content} &@~ ${query}`,
      score: sql`pgroonga_score(${chunks}.tableoid, ${chunks}.ctid)`,
    };
  let terms;
  if (fts.engine === "regconfig") terms = sql`plainto_tsquery(${fts.config}::regconfig, ${query})`;
  else {
    const { words, grams } = tokenize(query);
    // Only normalized letters and numbers enter the expression. A question can
    // introduce many unrelated bigrams at word boundaries.
    const expression = [[...new Set(words)].join(" & "), [...new Set(grams)].join(" | ")]
      .filter(Boolean)
      .join(" | ");
    terms = sql`to_tsquery('simple', ${expression})`;
    // The previous generated vector stored an unsegmented CJK run as one lexeme.
    // Keep exact matches on those rows until a manual rebuild replaces them.
    if (grams.length > 1) terms = sql`(${terms} || plainto_tsquery('simple', ${query}))`;
  }
  return {
    predicate: sql`${chunks.search} @@ ${terms}`,
    score: sql`ts_rank_cd(${chunks.search}, ${terms})`,
  };
}

export async function checkKnowledgeFts(db: Database, fts: KnowledgeFts) {
  const { engine } = fts;
  if (engine === "builtin") return;
  if (engine === "regconfig") {
    await db.execute(sql`SELECT ${fts.config}::regconfig`);
    return;
  }
  const result = await db.execute(sql`SELECT 1 FROM pg_extension WHERE extname=${engine}`);
  if (!result.rows.length)
    throw new Error(`KNOWLEDGE_FTS=${engine} requires PostgreSQL extension ${engine}`);
}
