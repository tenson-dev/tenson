import { Readable } from "node:stream";

import { afterEach, expect, it, vi } from "vitest";

import { parseWorkerEnv } from "../../../src/env";
import * as ssrf from "../../../src/lib/infra/ssrf";
import type { ApiRuntime } from "../../../src/lib/runtime/api";
import { createKnowledgeIndex } from "../../../src/modules/agent/knowledge/indexing/worker";
import {
  ParserFailure,
  parseDocument,
  type DocumentParser,
} from "../../../src/modules/agent/knowledge/parsers";
import { tableRows } from "../../../src/modules/agent/knowledge/parsers/html-table";
import { createDocumentParser } from "../../../src/modules/agent/knowledge/parsers/http";
import { createKnowledgeRoute } from "../../../src/modules/agent/knowledge/route";
import { samplePdf } from "../../support/pdf";

const signal = new AbortController().signal;
const file = { mimeType: "application/pdf", originalName: "secret.pdf", objectKey: "submitted" };
const options = {
  KNOWLEDGE_PARSER_URL: "http://parser:5001",
  KNOWLEDGE_PARSER_PROVIDER: "docling" as const,
  KNOWLEDGE_PARSER_API_KEY: "test-key",
};
const source = (bytes: Buffer) =>
  [
    { readObject: async () => Readable.from(bytes) },
    { ...file, sizeBytes: bytes.length },
    signal,
  ] as const;
const input = () => ({
  stream: Readable.from(Buffer.from("pdf")),
  file: { ...file, sizeBytes: 3 },
  signal,
});
const page = (start: number, text: string) => ({
  type: "paragraph" as const,
  text,
  location: { unit: "page" as const, start, end: start },
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("projects only the search configuration and parser status from a configured HTTP parser", async () => {
  const knowledge = {
    documentParser: createDocumentParser(options),
    documentParserMode: "always" as const,
    fts: { engine: "regconfig" as const, config: "pg_catalog.simple" },
  };
  const knowledgeIndex = createKnowledgeIndex({ knowledge } as Parameters<
    typeof createKnowledgeIndex
  >[0]);
  const router = createKnowledgeRoute({
    knowledgeIndex,
    knowledgeFts: knowledge.fts,
    protect: () => [],
  } as unknown as ApiRuntime);
  const response = await router.request("/api/agents/settings/knowledge-runtime");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    ftsEngine: "regconfig",
    ftsConfig: "pg_catalog.simple",
    parserConfigured: true,
    parserMode: "always",
  });
});

it("validates deployment settings before starting workers", () => {
  const env = { DATABASE_URL: "postgresql://localhost/test", REDIS_URL: "redis://localhost" };
  expect(parseWorkerEnv(env)).toMatchObject({
    KNOWLEDGE_FTS: { engine: "builtin" },
    KNOWLEDGE_PARSER_MODE: "fallback",
  });
  for (const engine of ["builtin", "pg_bigm", "pgroonga"]) {
    expect(parseWorkerEnv({ ...env, KNOWLEDGE_FTS: engine }).KNOWLEDGE_FTS).toEqual({ engine });
  }
  expect(
    parseWorkerEnv({ ...env, KNOWLEDGE_FTS: "regconfig:pg_catalog.simple" }).KNOWLEDGE_FTS,
  ).toEqual({ engine: "regconfig", config: "pg_catalog.simple" });
  for (const value of ["regconfig", "regconfig:", "regconfig:   ", "unknown"]) {
    expect(() => parseWorkerEnv({ ...env, KNOWLEDGE_FTS: value })).toThrow(/KNOWLEDGE_FTS/);
  }
  expect(() =>
    parseWorkerEnv({ ...env, KNOWLEDGE_PARSER_URL: options.KNOWLEDGE_PARSER_URL }),
  ).toThrow(/KNOWLEDGE_PARSER_PROVIDER/);
  expect(() => parseWorkerEnv({ ...env, KNOWLEDGE_PARSER_MODE: "always" })).toThrow(
    /KNOWLEDGE_PARSER_PROVIDER/,
  );
  expect(() => parseWorkerEnv({ ...env, KNOWLEDGE_PARSER_PROVIDER: "mineru" })).toThrow(
    /KNOWLEDGE_PARSER_URL/,
  );
});

it.each([
  "https://parser/path?token=key",
  "http://parser:8080/#fragment",
  "http://user@parser:5001",
  "file:///tmp/input",
  "http://parser:5001@evil.test",
])("rejects an invalid Document Parser URL %s", (url) => {
  expect(() => createDocumentParser({ ...options, KNOWLEDGE_PARSER_URL: url })).toThrow(
    /KNOWLEDGE_PARSER_URL/,
  );
});

it.each([
  ["http://parser:5001", "parser:5001"],
  ["https://example.com/api", "example.com"],
  ["http://[::1]:8080", "[::1]:8080"],
])("allows only the configured Document Parser host for %s", (url, host) => {
  const safeFetch = vi.spyOn(ssrf, "createSafeNetworkFetch");
  createDocumentParser({ ...options, KNOWLEDGE_PARSER_URL: url });
  expect(safeFetch).toHaveBeenCalledWith({ allowedHosts: [host] });
});

it("posts multipart to Docling with API key, separates pages and preserves headings", async () => {
  const send = vi.fn(async (request: Request) => {
    expect(request.url).toBe("http://parser:5001/v1/convert/file");
    expect(request.headers.get("x-api-key")).toBe("test-key");
    expect(request.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
    const form = await request.text();
    expect(form).toContain('name="files"; filename="document.pdf"');
    expect(form).toContain('name="do_ocr"\r\n\r\ntrue');
    expect(form).toContain('name="md_page_break_placeholder"\r\n\r\n<!-- knowledge-page-break -->');
    return Response.json({
      status: "success",
      document: { md_content: "# Guide<!-- knowledge-page-break -->Body" },
    });
  });
  vi.spyOn(ssrf, "createSafeNetworkFetch").mockReturnValue(send as typeof fetch);
  const result = await createDocumentParser(options)!.parse(input());
  expect(result.blocks).toMatchObject([
    { type: "heading", location: { start: 1 } },
    page(2, "Body"),
  ]);
});

it("reads zero-based MinerU content_list and HTML tables", async () => {
  vi.spyOn(ssrf, "createSafeNetworkFetch").mockReturnValue(async (request) => {
    expect(request).toBeInstanceOf(Request);
    const req = request as Request;
    expect(req.url).toContain("/file_parse");
    expect(req.headers.get("authorization")).toBe("Bearer test-key");
    expect(await req.text()).toContain('name="return_content_list"\r\n\r\ntrue');
    return Response.json({
      results: {
        document: {
          content_list: JSON.stringify([
            { type: "text", text_level: 1, text: "Title", page_idx: 0 },
            { type: "table", table_body: "<table><tr><td>Name</td></tr></table>", page_idx: 1 },
          ]),
        },
      },
    });
  });
  const result = await createDocumentParser({
    ...options,
    KNOWLEDGE_PARSER_PROVIDER: "mineru",
  })!.parse(input());
  expect(result.blocks).toMatchObject([
    { type: "heading", location: { start: 1 } },
    { type: "table", rows: [["Name"]], location: { start: 2 } },
  ]);
});

it("posts PDF bytes to PaddleOCR-VL and maps per-page Markdown", async () => {
  vi.spyOn(ssrf, "createSafeNetworkFetch").mockReturnValue(async (request) => {
    const req = request as Request;
    expect(req.url).toContain("/layout-parsing");
    expect(req.headers.get("authorization")).toBe("Bearer test-key");
    expect(await req.json()).toMatchObject({
      fileType: 0,
      file: Buffer.from("pdf").toString("base64"),
    });
    return Response.json({
      errorCode: 0,
      result: { layoutParsingResults: [{ markdown: { text: "A" } }, { markdown: { text: "B" } }] },
    });
  });
  const result = await createDocumentParser({
    ...options,
    KNOWLEDGE_PARSER_PROVIDER: "paddleocr-vl",
  })!.parse(input());
  expect(result.blocks).toEqual([page(1, "A"), page(2, "B")]);
});

it.each([302, 503, 200])(
  "fails closed without returning response content for status %i",
  async (status) => {
    const send = vi.fn(
      async () =>
        new Response("upstream secret", { status, headers: { location: "http://elsewhere/" } }),
    );
    vi.spyOn(ssrf, "createSafeNetworkFetch").mockReturnValue(send);
    const failure = await createDocumentParser(options)!
      .parse(input())
      .catch((error: Error) => error);
    expect(failure).toBeInstanceOf(ParserFailure);
    expect(failure).toMatchObject({ message: "parser_unavailable", code: "parser_unavailable" });
    expect((failure as Error).cause).toBeUndefined();
    expect((failure as Error).stack).not.toContain("upstream secret");
    expect(JSON.stringify(failure)).not.toContain("upstream secret");
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it.each([
  [undefined, 2],
  [3, 3],
])("limits simultaneous uploads with concurrency %s", async (concurrency, expected) => {
  const release = Promise.withResolvers<void>();
  let inFlight = 0,
    peak = 0;
  vi.spyOn(ssrf, "createSafeNetworkFetch").mockReturnValue(async () => {
    peak = Math.max(peak, ++inFlight);
    if (inFlight === expected) release.resolve();
    await release.promise;
    inFlight--;
    return Response.json({ status: "success", document: { md_content: "ok" } });
  });
  const parser = createDocumentParser({ ...options, concurrency })!;
  await Promise.all(Array.from({ length: 5 }, () => parser.parse(input())));
  expect(peak).toBe(expected);
});

it("rejects oversized cells and provider placeholders as OCR text", async () => {
  const scan = source(samplePdf(1, []));
  const parse: DocumentParser["parse"] = async () => ({
    blocks: [
      { type: "table", location: { unit: "page", start: 1, end: 1 }, rows: [["x".repeat(2001)]] },
    ],
  });
  await expect(parseDocument(...scan, { parse })).rejects.toMatchObject({
    code: "parser_unavailable",
  });
  vi.spyOn(ssrf, "createSafeNetworkFetch").mockReturnValue(async () =>
    Response.json({ status: "success", document: { md_content: "<!-- image -->" } }),
  );
  await expect(parseDocument(...scan, createDocumentParser(options))).rejects.toMatchObject({
    code: "parser_unavailable",
  });
});

it("bounds stalled requests and rejects partial successes", async () => {
  vi.spyOn(ssrf, "createSafeNetworkFetch").mockReturnValue(
    async () => new Promise<Response>(() => {}),
  );
  await expect(
    createDocumentParser({ ...options, timeoutMs: 20 })!.parse(input()),
  ).rejects.toMatchObject({ code: "parser_unavailable" });
  vi.spyOn(ssrf, "createSafeNetworkFetch").mockReturnValue(async () =>
    Response.json({ status: "partial_success", document: { md_content: "partial" } }),
  );
  await expect(createDocumentParser(options)!.parse(input())).rejects.toMatchObject({
    code: "parser_unavailable",
  });
});

it("uses external parsing only for missing pages or always mode and keeps original text and order", async () => {
  const parse = vi.fn<DocumentParser["parse"]>(async () => ({
    blocks: [page(1, "alternate"), page(2, "ocr")],
  }));
  const text = source(samplePdf(1, [1]));
  await parseDocument(...text, { parse });
  expect(parse).not.toHaveBeenCalled();
  const mixed = await parseDocument(...source(samplePdf(3, [1, 3])), { parse });
  expect(parse.mock.calls[0]![0].pages).toEqual([2]);
  expect(mixed.blocks).toEqual([page(1, "中文测试1"), page(2, "ocr"), page(3, "中文测试3")]);
  const delegated = await parseDocument(...source(samplePdf(2, [1, 2])), { parse }, "always");
  expect(parse.mock.calls[1]![0].pages).toBeUndefined();
  expect(delegated.blocks[0]).toEqual(page(1, "alternate"));
  expect(parse).toHaveBeenCalledTimes(2);
  await expect(
    parseDocument(...source(samplePdf(3, [1, 2])), { parse }, "always"),
  ).rejects.toMatchObject({ code: "parser_unavailable" });
});

it("never publishes scans or hybrid PDFs when OCR is absent, incomplete or failed", async () => {
  await expect(parseDocument(...source(samplePdf(1, [])))).rejects.toMatchObject({
    code: "ocr_required",
  });
  for (const parser of [
    {
      parse: async () => {
        throw new Error("credential");
      },
    },
    { parse: async () => ({ blocks: [page(1, "duplicate")] }) },
    { parse: async () => ({ blocks: [page(2, "   ")] }) },
  ] satisfies DocumentParser[]) {
    await expect(parseDocument(...source(samplePdf(2, [1])), parser)).rejects.toMatchObject({
      code: "parser_unavailable",
    });
  }
});

it("keeps non-PDF coordinates local in Docling always mode", async () => {
  const parser = createDocumentParser(options)!;
  expect(parser.supports?.("application/pdf")).toBe(true);
  for (const mime of [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "text/plain",
    "text/markdown",
  ])
    expect(parser.supports?.(mime)).toBe(false);
  const [storage, pdf] = source(Buffer.from("# A\ntext"));
  const result = await parseDocument(
    storage,
    { ...pdf, originalName: "guide.md", mimeType: "text/markdown" },
    signal,
    parser,
    "always",
  );
  expect(result.blocks).toMatchObject([
    { type: "heading", location: { unit: "line", start: 1 } },
    { type: "paragraph", location: { unit: "line", start: 2 } },
  ]);
});

it("sends Docling the inclusive page range and restores offsets without replacing intervening text", async () => {
  vi.spyOn(ssrf, "createSafeNetworkFetch").mockReturnValue(async (request) => {
    const form = await (request as Request).text();
    expect(
      Array.from(form.matchAll(/name="page_range"\r\n\r\n(\d+)/g), (match) => match[1]),
    ).toEqual(["2", "4"]);
    return Response.json({
      status: "success",
      document: {
        md_content: ["second", "duplicate", "fourth"].join("<!-- knowledge-page-break -->"),
      },
    });
  });
  const result = await parseDocument(
    ...source(samplePdf(4, [1, 3])),
    createDocumentParser(options),
  );
  expect(result.blocks).toEqual([
    page(1, "中文测试1"),
    page(2, "second"),
    page(3, "中文测试3"),
    page(4, "fourth"),
  ]);
});

it("decodes complete OCR table entities once and preserves literal or invalid input", () => {
  const symbols =
    "&apos;&mdash;&ndash;&hellip;&times;&divide;&plusmn;&copy;&reg;&trade;&lsquo;&rsquo;&ldquo;&rdquo;";
  const literal = "R&D &unknown; &constructor; &amp &#0; &#xD800; &#1114112; &#xZZ;";
  expect(
    tableRows(`<td>${symbols}</td><td>&#20013;&#X1F600;&amp;lt;</td><td>${literal}</td>`),
  ).toEqual([["'—–…×÷±©®™‘’“”", "中😀&lt;", literal]]);
});

const html =
  '<TABLE class="sample"><col><TR><TH>R&D&nbsp;team</TH><TH>Name</TH></TR>' +
  '<tr><td>a<br>b<br />c<BR>d<img src="x"><hr></td><td>&amp;&lt;&gt;&quot;&#65;&#x42;</td></tr>' +
  "<td>stray</td></TABLE>";
const table = {
  type: "table",
  rows: [["R&D team", "Name"], ["a\nb\nc\nd", '&<>"AB'], ["stray"]],
  location: { unit: "page", start: 3, end: 3 },
};

it("sends MinerU zero-based bounds and reads HTML on absolute pages, skipping empty tables", async () => {
  vi.spyOn(ssrf, "createSafeNetworkFetch").mockReturnValue(async (request) => {
    const form = await (request as Request).text();
    expect(form).toContain('name="start_page_id"\r\n\r\n2');
    expect(form).toContain('name="end_page_id"\r\n\r\n4');
    return Response.json({
      results: {
        doc: {
          content_list: JSON.stringify([
            { type: "table", table_body: "<table></table>", page_idx: 2 },
            { type: "table", table_body: html, page_idx: 2 },
            { type: "text", text: "last", page_idx: 4 },
          ]),
        },
      },
    });
  });
  const parser = createDocumentParser({ ...options, KNOWLEDGE_PARSER_PROVIDER: "mineru" })!;
  expect((await parser.parse({ ...input(), pages: [5, 3] })).blocks).toEqual([
    table,
    page(5, "last"),
  ]);
});

it("preserves PaddleOCR-VL Markdown order around HTML tables and drops empty tables", async () => {
  vi.spyOn(ssrf, "createSafeNetworkFetch").mockReturnValue(async () =>
    Response.json({
      errorCode: 0,
      result: {
        layoutParsingResults: [
          "first",
          "second",
          "# Title\n<table></table>\n" + html + "\nAfter",
        ].map((text) => ({ markdown: { text } })),
      },
    }),
  );
  const parser = createDocumentParser({ ...options, KNOWLEDGE_PARSER_PROVIDER: "paddleocr-vl" })!;
  expect((await parser.parse(input())).blocks).toMatchObject([
    page(1, "first"),
    page(2, "second"),
    { type: "heading", title: "Title" },
    table,
    page(3, "After"),
  ]);
});

it("keeps invalid PDFs, page limits and local storage failures out of parser_unavailable", async () => {
  const parse = vi.fn<DocumentParser["parse"]>();
  await expect(
    parseDocument(...source(Buffer.from("corrupt")), { parse }, "always"),
  ).rejects.toMatchObject({ code: "INVALID_DOCUMENT" });
  await expect(
    parseDocument(...source(samplePdf(501, [])), { parse }, "always"),
  ).rejects.toMatchObject({ code: "PAGE_LIMIT" });
  const failure = new Error("storage unavailable");
  await expect(
    parseDocument(
      {
        readObject: async () => {
          throw failure;
        },
      },
      input().file,
      signal,
      { parse },
      "always",
    ),
  ).rejects.toBe(failure);
  expect(parse).not.toHaveBeenCalled();
});

it.each(["always", "fallback"] as const)(
  "counts every page of a multi-page block in %s mode",
  async (mode) => {
    const block = { ...page(1, "both"), location: { unit: "page" as const, start: 1, end: 2 } };
    const parser = { parse: async () => ({ blocks: [block] }) };
    const result = await parseDocument(...source(samplePdf(2, [])), parser, mode);
    expect(result.blocks).toEqual([block]);
    await expect(parseDocument(...source(samplePdf(3, [])), parser, mode)).rejects.toMatchObject({
      code: "parser_unavailable",
    });
  },
);
