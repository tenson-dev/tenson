import { fileURLToPath } from "node:url";

import type { AttachmentInputs } from "@tenson/agent/server";
import type { AttachmentFacts } from "@tenson/shared";

import { DEFAULT_MAX_IMPORT_TOTAL_CHARS } from "../../../excel/import";
import { MAX_IMAGE_PIXELS } from "./images";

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

export function pdfMode(input?: AttachmentInputs["pdf"], image?: AttachmentInputs["image"]) {
  if (input) return input.transport === "file" ? "pdfFile" : "pdfInline";
  return image ? "pdfImages" : "pdfText";
}

// A native document already includes every page. Only the local text path
// needs an additional image for pages with no non-whitespace text.
export function pdfPlan(size: number, facts: PdfFacts, inputs: AttachmentInputs) {
  const native = pdfTransport(size, facts, inputs.pdf);
  const image = !native && facts.textPages.length < facts.pages ? inputs.image : undefined;
  return { native, image, mode: pdfMode(native, image) } as const;
}

async function openPdf(bytes: Buffer, signal: AbortSignal) {
  const { getDocument, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  signal.throwIfAborted();
  // Without local character maps, a CJK font may look like a scan. Never
  // delegate resource loading to a Worker that can fetch arbitrary URLs.
  return getDocument({
    data: Uint8Array.from(bytes),
    useWorkerFetch: false,
    useSystemFonts: false,
    stopAtErrors: true,
    maxImageSize: MAX_IMAGE_PIXELS,
    cMapUrl: fileURLToPath(new URL("cmaps/", pdfPackage)),
    cMapPacked: true,
    wasmUrl: fileURLToPath(new URL("wasm/", pdfPackage)),
    iccUrl: fileURLToPath(new URL("iccs/", pdfPackage)),
    standardFontDataUrl: fileURLToPath(new URL("standard_fonts/", pdfPackage)),
    verbosity: VerbosityLevel.ERRORS,
  });
}

// Allocate for the largest possible raster before choosing history. This
// keeps a folded turn from ever decoding pixels or writing a derived object.
export const PDF_IMAGE_EDGE = 1536;
export const PDF_IMAGE_BYTES = 2 * 1024 * 1024;

export async function mapPdfImages<T>(
  pages: number[],
  load: () => Promise<Buffer>,
  signal: AbortSignal,
  visit: (page: number, render: () => Promise<Buffer>) => Promise<T>,
) {
  // A signed derivative can already exist for every requested page. Open
  // the original lazily, then share one parser across cache misses.
  let task: Awaited<ReturnType<typeof openPdf>> | undefined;
  async function render(position: number) {
    signal.throwIfAborted();
    task ??= await openPdf(await load(), signal);
    const doc = await task.promise;
    const page = await doc.getPage(position);
    try {
      const { createCanvas } = await import("@napi-rs/canvas");
      const { width, height } = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: PDF_IMAGE_EDGE / Math.max(width, height) });
      const canvas = createCanvas(
        Math.min(PDF_IMAGE_EDGE, Math.ceil(viewport.width)),
        Math.min(PDF_IMAGE_EDGE, Math.ceil(viewport.height)),
      );
      signal.throwIfAborted();
      const painting = page.render({ canvas, viewport, background: "white" });
      const cancel = () => painting.cancel();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await painting.promise;
        signal.throwIfAborted();
        const data = await canvas.encode("webp", 80);
        signal.throwIfAborted();
        if (data.length > PDF_IMAGE_BYTES) throw new Error("PDF page exceeds image reservation");
        return data;
      } finally {
        signal.removeEventListener("abort", cancel);
        canvas.width = canvas.height = 0;
      }
    } finally {
      page.cleanup();
    }
  }
  try {
    const results: T[] = [];
    for (const number of pages) {
      signal.throwIfAborted();
      results.push(await visit(number, () => render(number)));
    }
    return results;
  } finally {
    await task?.destroy();
  }
}

export async function readPdfPages(
  bytes: Buffer,
  signal: AbortSignal,
  visit?: (page: number, text: string) => void,
  range?: { position?: number; end?: number },
  maxPages = MAX_PDF_PAGES,
): Promise<PdfFacts | "INVALID_DOCUMENT" | "PAGE_LIMIT" | "CHARACTER_LIMIT"> {
  const task = await openPdf(bytes, signal);
  try {
    const document = await task.promise;
    const pages = document.numPages;
    if (pages > maxPages) return "PAGE_LIMIT";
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
