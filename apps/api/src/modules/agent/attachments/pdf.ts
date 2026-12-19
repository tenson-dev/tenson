import { fileURLToPath } from "node:url";

import type { AttachmentInputs } from "@workspace/agent/server";
import type { AttachmentFacts } from "@workspace/shared";

import { DEFAULT_MAX_IMPORT_TOTAL_CHARS } from "../../excel/import";

const pdfPackage = import.meta.resolve("pdfjs-dist/package.json");
export const MAX_PDF_PAGES = 500;
export const NATIVE_PDF_PAGES = 100;
export const INLINE_PDF_BYTES = 4 * 1024 * 1024;

export type PdfFacts = Extract<AttachmentFacts, { kind: "pdf" }>;

export function pdfTransport(size: number, facts: PdfFacts, input?: AttachmentInputs["pdf"]) {
  if (!input || facts.pages > NATIVE_PDF_PAGES) return;
  if (size <= INLINE_PDF_BYTES) return { transport: "inline" } as const;
  if (input.transport === "file") return input;
}

export function pdfMode(input?: AttachmentInputs["pdf"]) {
  return input?.transport === "file" ? "pdfFile" : input ? "pdfInline" : "pdfText";
}

export async function readPdfPages(
  bytes: Buffer,
  signal: AbortSignal,
  visit?: (page: number, text: string) => void,
  range?: { position?: number; end?: number },
): Promise<PdfFacts | "INVALID_DOCUMENT" | "PAGE_LIMIT" | "CHARACTER_LIMIT"> {
  const { getDocument, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  signal.throwIfAborted();
  // Without local character maps, a CJK font may look like a scan. Never
  // delegate resource loading to a Worker that can fetch arbitrary URLs.
  const task = getDocument({
    data: Uint8Array.from(bytes),
    useWorkerFetch: false,
    useSystemFonts: false,
    stopAtErrors: true,
    cMapUrl: fileURLToPath(new URL("cmaps/", pdfPackage)),
    cMapPacked: true,
    standardFontDataUrl: fileURLToPath(new URL("standard_fonts/", pdfPackage)),
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const document = await task.promise;
    const pages = document.numPages;
    if (pages > MAX_PDF_PAGES) return "PAGE_LIMIT";
    const textPages: number[] = [];
    let characters = 0;
    const end = Math.min(pages, range?.end ?? pages);
    for (let position = range?.position ?? 1; position <= end; position++) {
      signal.throwIfAborted();
      const page = await document.getPage(position);
      try {
        const reader = page.streamTextContent().getReader();
        let text = "";
        let hasText = false;
        try {
          while (true) {
            signal.throwIfAborted();
            const chunk = await reader.read();
            if (chunk.done) break;
            for (const item of chunk.value.items) {
              if (!("str" in item)) continue;
              const value = item.str + (item.hasEOL ? "\n" : "");
              characters += value.length;
              if (characters > DEFAULT_MAX_IMPORT_TOTAL_CHARS) return "CHARACTER_LIMIT";
              hasText ||= /\S/u.test(item.str);
              if (visit) text += value;
            }
          }
        } finally {
          reader.releaseLock();
        }
        if (hasText) textPages.push(position);
        visit?.(position, text.trim());
      } finally {
        page.cleanup();
      }
    }
    return { kind: "pdf", pages, textPages, textCharacters: characters };
  } catch {
    signal.throwIfAborted();
    return "INVALID_DOCUMENT";
  } finally {
    await task.destroy();
  }
}
