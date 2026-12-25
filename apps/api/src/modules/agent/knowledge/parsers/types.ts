import type { Readable } from "node:stream";

import type { schema } from "@tenson/db";
import type { KnowledgeLocation } from "@tenson/shared";

export type Block = { location: KnowledgeLocation } & (
  | { type: "heading"; level: number; text: string; title: string }
  | { type: "paragraph" | "code" | "list"; text: string }
  | { type: "table"; rows: string[][]; positions?: number[] }
);
export interface ParsedDocument {
  blocks: Block[];
  pagesWithoutText?: number[];
}
export interface ParserInput {
  file: Pick<schema.FileRow, "mimeType" | "originalName" | "sizeBytes" | "objectKey">;
  stream: Readable;
  signal: AbortSignal;
  strategy?: "fixed" | "structure";
  /** One-based PDF pages requiring OCR. Locations retain the original page numbers. */
  pages?: readonly number[];
}
export interface DocumentParser {
  supports?(mimeType: string): boolean;
  parse(input: ParserInput): Promise<ParsedDocument>;
}
export interface HttpParserAdapter {
  path: string;
  supports: (mime: string) => boolean;
  applyAuth(headers: Headers, key: string): void;
  body(file: File, pages?: readonly number[]): FormData | Promise<string>;
  blocks(data: unknown, pages?: readonly number[]): Block[];
}
export class ParserFailure extends Error {
  constructor(readonly code: "ocr_required" | "parser_unavailable") {
    super(code);
  }
}
