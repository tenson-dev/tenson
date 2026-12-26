import { Readable } from "node:stream";

import { knowledgeHitKey, type KnowledgeHit } from "@tenson/shared";
import { PgDialect } from "drizzle-orm/pg-core";
import ExcelJS from "exceljs";
import { zipSync } from "fflate";
import { expect, it, vi } from "vitest";

import { chunkDocument } from "../../../src/modules/agent/knowledge/indexing/chunks";
import {
  tokenize,
  lexicalQuery,
  searchVector,
} from "../../../src/modules/agent/knowledge/indexing/fts";
import { parseDocument } from "../../../src/modules/agent/knowledge/parsers";
import { docxBlocks } from "../../../src/modules/agent/knowledge/parsers/docx";
import { markdownBlocks } from "../../../src/modules/agent/knowledge/parsers/markdown";
import { parentHits } from "../../../src/modules/agent/knowledge/search";
import { chunkSettings, retrievalDefaults } from "../../../src/modules/agent/knowledge/settings";
import { createSettingsReader } from "../../../src/modules/settings/reader";

const dialect = new PgDialect();
const options = {
  chunkSize: 48,
  chunkOverlap: 8,
  parentMaxChars: 400,
  chunkStrategy: "structure" as const,
};
const signal = new AbortController().signal;
const split = (text: string, config = options) =>
  chunkDocument({ blocks: markdownBlocks(text.split("\n")) }, config, signal);

it("loads a single global chunking window and bounds overlap after an independent reset", async () => {
  const defaults = await chunkSettings();
  expect(defaults).toEqual({
    chunkStrategy: "structure",
    chunkSize: 512,
    chunkOverlap: 64,
    parentMaxChars: 2000,
  });
  const entries = new Map(
    Object.entries({
      "agent.knowledge.chunkStrategy": "fixed",
      "agent.knowledge.chunkSize": "33",
      "agent.knowledge.parentMaxChars": "800",
      "agent.knowledge.retrievalTopK": "2",
      "agent.knowledge.minScorePercent": "35",
    }).map(
      ([configKey, configValue]) =>
        [configKey, { configKey, configValue, name: configKey, isBuiltin: true }] as const,
    ),
  );
  const queryValues = vi.fn(async () => entries);
  const settings = createSettingsReader({
    queryValues,
    getByKey: async (key) => entries.get(key) ?? null,
    queryValue: vi.fn(),
    getPublic: vi.fn(),
    invalidate: vi.fn(),
    flush: vi.fn(),
  });
  expect(await chunkSettings(settings)).toEqual({
    chunkStrategy: "fixed",
    chunkSize: 33,
    chunkOverlap: 16,
    parentMaxChars: 800,
  });
  expect(queryValues).toHaveBeenCalledTimes(1);
  expect(await retrievalDefaults(settings)).toEqual({ retrievalTopK: 2, minScore: 0.35 });
  entries.clear();
  expect(await chunkSettings(settings)).toEqual(defaults);
  expect(await retrievalDefaults(settings)).toStrictEqual({
    retrievalTopK: 5,
    minScore: undefined,
  });
});

it("normalizes Latin words and emits overlapping Unicode CJK grams without crossing punctuation", () => {
  expect(tokenize("ＡPI中文测试 ÉCOLE 123 あいう、カタカナ 한글 𠀀")).toEqual({
    words: ["api", "école", "123"],
    grams: ["中文", "文测", "测试", "あい", "いう", "カタ", "タカ", "カナ", "한글", "𠀀"],
  });
  expect(tokenize("a中b日")).toEqual({ words: ["a", "b"], grams: ["中", "日"] });
  expect(tokenize("!?")).toEqual({ words: [], grams: [] });
  expect(dialect.sqlToQuery(searchVector("搜索引擎 Test")!).params).toEqual([
    "test 搜索 索引 引擎",
  ]);
  const query = lexicalQuery("怎么搜索？'! | *");
  expect(dialect.sqlToQuery(query.predicate).params).toEqual([
    "怎么 | 么搜 | 搜索",
    "怎么搜索？'! | *",
  ]);
  expect(dialect.sqlToQuery(query.score).sql).toContain("ts_rank_cd");
  expect(dialect.sqlToQuery(lexicalQuery("paid leave").predicate).params).toEqual(["paid & leave"]);
});

it.each([
  ["test \u0301", "test"],
  ["b\u0308c", "bc"],
  ["สวัสดี", "สวสด"],
  ["\u0301", ""],
  ["İ", "i"],
  ["か\u3099く", "がく"],
])("normalizes combining marks consistently for indexing and querying %s", (query, term) => {
  expect(dialect.sqlToQuery(searchVector(query)!).params).toEqual([term]);
  expect(dialect.sqlToQuery(lexicalQuery(query).predicate).params).toEqual([term]);
});

it("binds regconfig and queries indexed content for optional PostgreSQL extensions", () => {
  const config = { engine: "regconfig" as const, config: "custom.zh" };
  expect(dialect.sqlToQuery(searchVector("中文", config)!).params).toEqual(["custom.zh", "中文"]);
  expect(dialect.sqlToQuery(lexicalQuery("中文", config).predicate)).toMatchObject({
    params: ["custom.zh", "中文"],
    sql: expect.stringContaining("plainto_tsquery"),
  });
  const bigm = lexicalQuery("50%_off", { engine: "pg_bigm" });
  expect(dialect.sqlToQuery(bigm.predicate)).toMatchObject({
    sql: '"agent_knowledge_chunks"."content" =% $1',
    params: ["50%_off"],
  });
  expect(dialect.sqlToQuery(bigm.score)).toMatchObject({
    sql: 'bigm_similarity("agent_knowledge_chunks"."content", $1)',
    params: ["50%_off"],
  });
  const groonga = lexicalQuery("中文 检索", { engine: "pgroonga" });
  expect(dialect.sqlToQuery(groonga.predicate)).toMatchObject({
    sql: '"agent_knowledge_chunks"."content" &@~ $1',
    params: ["中文 检索"],
  });
  expect(dialect.sqlToQuery(groonga.score).sql).toBe(
    'pgroonga_score("agent_knowledge_chunks".tableoid, "agent_knowledge_chunks".ctid)',
  );
});

it("keeps code fences literal, tracks heading levels, bounds Unicode sections and overlaps children", () => {
  const body = "😀".repeat(802);
  const { sections, pieces } = split(
    "# A\n## B\n" + body + "\n```ts\n# literal\n```\n- item\n## C\nlast",
  );
  expect(sections.every((s) => Array.from(s.content).length <= 400)).toBe(true);
  expect(sections.at(-1)?.headingPath).toEqual(["A", "C"]);
  expect(sections.find((s) => s.content.includes("literal"))?.headingPath).toEqual(["A", "B"]);
  expect(pieces.every((c) => Array.from(c.content).length <= 48 && !c.content.includes("�"))).toBe(
    true,
  );
  expect(split("a".repeat(40) + "boundary" + "b".repeat(3)).pieces[1]?.content).toBe("boundarybbb");
  expect(() => split(" ".repeat(410000) + "end")).toThrow("CHARACTER_LIMIT");
});

it("repeats Markdown headers for every table section and child and preserves all escaped cells", () => {
  const header = "| key | value |\n| --- | --- |";
  const rows = Array.from({ length: 90 }, (_, i) => "| " + i + " | x\\|y |");
  const { sections, pieces } = split(["# A", header, ...rows].join("\n"));
  const tables = sections.slice(1);
  expect(tables.length).toBeGreaterThan(1);
  expect(tables.every((s) => s.content.length <= 400 && s.content.startsWith(header))).toBe(true);
  expect(
    pieces
      .slice(1)
      .every(
        (p) => p.content.startsWith(header) && p.content.length <= 48 && p.headingPath?.[0] === "A",
      ),
  ).toBe(true);
  expect(pieces.slice(1).flatMap((p) => p.content.split("\n").slice(2))).toEqual(rows);
  expect(split([header, ...rows.slice(0, 5)].join("\n")).sections).toHaveLength(1);
  const wide = header + "\n| 1 | " + "x".repeat(400) + " |";
  const result = split(wide + "\n| 2 | next |");
  for (const groups of [result.sections, result.pieces]) {
    expect(groups.map((group) => group.content)).toEqual([wide, header + "\n| 2 | next |"]);
  }
});

it.each([
  ["## A | B", "heading"],
  ["```js | sample", "code"],
  ["~~~text | example", "code"],
  ["", "paragraph"],
])("ends a Markdown table before %s", (line, type) => {
  const blocks = markdownBlocks(["| key |", "| --- |", "| value |", line, "| literal |"]);
  expect(blocks[0]).toMatchObject({
    type: "table",
    rows: [["key"], ["value"]],
    location: { end: 3 },
  });
  expect(blocks[1]).toMatchObject({ type, location: { start: 4 } });
});

it("skips empty tables from a custom Document Parser", () => {
  const location = { unit: "page" as const, start: 1, end: 1 };
  const { sections, pieces } = chunkDocument(
    {
      blocks: [
        { type: "table", rows: [], location },
        { type: "paragraph", text: "body", location },
      ],
    },
    options,
    signal,
  );
  expect(sections).toMatchObject([{ content: "body" }]);
  expect(pieces).toMatchObject([{ content: "body" }]);
});

it("uses actual XLSX row numbers for split Knowledge Sections and Knowledge Chunks", async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Items");
  sheet.getCell("A1").value = "Item";
  sheet.getCell("A3").value = "x".repeat(250);
  sheet.getCell("A9").value = "y".repeat(250);
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  const parsed = await parseDocument(
    { readObject: async () => Readable.from(bytes) },
    {
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      originalName: "items.xlsx",
      objectKey: "items",
      sizeBytes: bytes.length,
    },
    signal,
  );
  const { sections, pieces } = chunkDocument(parsed, options, signal);
  for (const groups of [sections, pieces]) {
    expect(groups.map((group) => group.location)).toEqual([
      { unit: "row", sheet: "Items", start: 1, end: 3 },
      { unit: "row", sheet: "Items", start: 9, end: 9 },
    ]);
  }
});

it("excludes blank CSV records from the preceding table split without renumbering data rows", async () => {
  const bytes = Buffer.from(["item", "a".repeat(250), "", "", "b".repeat(250)].join("\n"));
  const parsed = await parseDocument(
    { readObject: async () => Readable.from(bytes) },
    {
      mimeType: "text/csv",
      originalName: "items.csv",
      objectKey: "items",
      sizeBytes: bytes.length,
    },
    signal,
  );
  const { sections, pieces } = chunkDocument(parsed, options, signal);
  for (const groups of [sections, pieces]) {
    expect(groups.map((group) => group.location)).toEqual([
      { unit: "row", sheet: "CSV", start: 1, end: 2 },
      { unit: "row", sheet: "CSV", start: 5, end: 5 },
    ]);
  }
});

it("preserves fixed sliding windows and original Markdown lines", async () => {
  const data = Buffer.from("# Read\n| id |\n| --- |\n| 3 |");
  const file = {
    mimeType: "text/markdown",
    originalName: "read.md",
    objectKey: "key",
    sizeBytes: data.length,
  };
  const parsed = await parseDocument(
    { readObject: async () => Readable.from(data) },
    file,
    signal,
    undefined,
    "fallback",
    "fixed",
  );
  const { sections, pieces } = chunkDocument(
    parsed,
    { ...options, chunkStrategy: "fixed" },
    signal,
  );
  expect(sections).toHaveLength(0);
  expect(pieces).toMatchObject([
    { content: data.toString(), location: { unit: "line", start: 1, end: 4 } },
  ]);
});

it("extracts DOCX headings and cells in source order and CSV quoted rows with sheet coordinates", async () => {
  async function parse(mimeType: string, data: Buffer) {
    return parseDocument(
      { readObject: async () => Readable.from(data) },
      { mimeType, originalName: "test", objectKey: "test", sizeBytes: data.length },
      signal,
    );
  }
  const p = (s: string) => "<w:p><w:r><w:t>" + s + "</w:t></w:r></w:p>";
  const row = (s: string) => "<w:tr><w:tc>" + p(s) + "</w:tc></w:tr>";
  const xml =
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    p("Guide").replace("<w:p>", '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>') +
    p("Costs").replace("<w:p>", '<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr>') +
    "<w:tbl>" +
    row("Item") +
    row("Book") +
    "</w:tbl></w:body></w:document>";
  const doc = await parse(
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    Buffer.from(zipSync({ "word/document.xml": Buffer.from(xml) })),
  );
  expect(chunkDocument(doc, options, signal).sections.at(-1)).toMatchObject({
    headingPath: ["Guide", "Costs"],
    content: "| Item |\n| --- |\n| Book |",
    location: { start: 3, end: 4 },
  });
  const csv = await parse("text/csv", Buffer.from('name,value\n"a,b",7'));
  expect(csv.blocks[0]).toMatchObject({
    type: "table",
    rows: [
      ["name", "value"],
      ["a,b", "7"],
    ],
    location: { sheet: "CSV", start: 1, end: 2 },
  });
});

it("resolves DOCX styles and preserves nested paragraphs and tables without emitting empty tables", () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const styles = `<w:styles ${ns}>
    <w:style w:styleId="a"><w:name w:val="heading 1"/></w:style>
    <w:style w:styleId="b"><w:name w:val="标题 2"/></w:style>
    <w:style w:styleId="c"><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
  </w:styles>`;
  const xml = `<w:document ${ns}><w:body>
    <w:tbl/>
    <w:p><w:pPr><w:pStyle w:val="a"/></w:pPr><w:r><w:t>Guide</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="b"/></w:pPr><w:r><w:t>Costs</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="c"/></w:pPr><w:r><w:t>Pre</w:t>
      <w:txbxContent><w:p><w:r><w:t>Inside</w:t></w:r></w:p></w:txbxContent>
      <w:t>fix</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Outer</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Inner</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      <w:p><w:r><w:t>After</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:tbl><w:tr><w:tc/></w:tr></w:tbl>
  </w:body></w:document>`;
  const blocks = docxBlocks(
    Buffer.from(
      zipSync({
        "word/document.xml": Buffer.from(xml),
        "word/styles.xml": Buffer.from(styles),
      }),
    ),
  );
  expect(blocks).toMatchObject([
    { type: "heading", level: 1, title: "Guide" },
    { type: "heading", level: 2, title: "Costs" },
    { type: "paragraph", text: "Inside" },
    { type: "heading", level: 3, title: "Prefix" },
    { type: "table", rows: [["Outer\nInner\nAfter"]], location: { start: 5, end: 7 } },
    { type: "table", location: { start: 8, end: 8 } },
  ]);
  expect(chunkDocument({ blocks }, options, signal).sections.at(-2)).toMatchObject({
    headingPath: ["Guide", "Costs", "Prefix"],
    location: { start: 5, end: 7 },
  });
});

it("backfills the highest ranked child before topK while leaving unparented chunks independent", () => {
  const hit: KnowledgeHit = {
    knowledgeBaseId: 1,
    documentName: "Doc",
    documentId: 2,
    ordinal: 1,
    sectionId: 3,
    content: "child",
    headingPath: ["A"],
    location: { unit: "line", start: 2, end: 2 },
    hybridScore: 0.02,
    rerankScore: 0.9,
  };
  const legacy = { ...hit, sectionId: null };
  expect(knowledgeHitKey(hit)).toBe(knowledgeHitKey({ ...hit, ordinal: 2 }));
  expect(knowledgeHitKey(legacy)).not.toBe(knowledgeHitKey({ ...legacy, documentId: 3 }));
  const parent = { content: "parent", location: { ...hit.location, start: 1 } };
  const result = parentHits(
    [hit, { ...hit, ordinal: 2, rerankScore: 0.1 }, legacy, { ...legacy, ordinal: 3 }],
    new Map([[3, parent]]),
    3,
  );
  expect(result).toEqual([{ ...hit, ...parent }, legacy, { ...legacy, ordinal: 3 }]);
});
