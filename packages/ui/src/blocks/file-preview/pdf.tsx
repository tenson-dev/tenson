import {
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUp01Icon,
  ZoomInIcon,
  ZoomOutIcon,
} from "@hugeicons/core-free-icons";
import { Input } from "@workspace/ui/components/input";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { AnnotationMode, getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import {
  EventBus,
  FindState,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
} from "pdfjs-dist/web/pdf_viewer.mjs";

import "pdfjs-dist/web/pdf_viewer.css";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { PreviewButton, PreviewControls, type RendererProps } from "./controls";

GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).href;

// PDF.js asks for resources by their original name. Vite emits separate hashed
// URLs, so resolve only the CMaps, fonts and decoders this document requests.
class PdfResources {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const url =
      kind === "cMapUrl"
        ? new URL(`../../../node_modules/pdfjs-dist/cmaps/${filename}`, import.meta.url)
        : kind === "standardFontDataUrl"
          ? new URL(`../../../node_modules/pdfjs-dist/standard_fonts/${filename}`, import.meta.url)
          : new URL(`../../../node_modules/pdfjs-dist/wasm/${filename}`, import.meta.url);
    const response = await fetch(url);
    if (!response.ok) throw new Error(filename);
    return new Uint8Array(await response.arrayBuffer());
  }
}

type Matches = { current: number; total: number };

export default function PdfPreview({ content, labels, onError }: RendererProps) {
  const container = useRef<HTMLDivElement>(null);
  const viewer = useRef<PDFViewer | null>(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Matches>();
  const fail = useEffectEvent(onError);

  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    const eventBus = new EventBus();
    const linkService = new PDFLinkService({ eventBus });
    linkService.externalLinkEnabled = false;
    const findController = new PDFFindController({ eventBus, linkService });
    const options = {
      container: container.current!,
      eventBus,
      linkService,
      findController,
      abortSignal: signal,
      // Draw stamps and saved form appearances without making form fields editable.
      annotationMode: AnnotationMode.ENABLE,
    };
    const reader = new PDFViewer(options);
    viewer.current = reader;
    linkService.setViewer(reader);
    // The dialog can finish resizing after the viewport changes. Refit its actual
    // reading area without overriding an explicit user zoom.
    const resize = new ResizeObserver(() => {
      if (reader.currentScaleValue === "auto") reader.currentScaleValue = "auto";
    });
    resize.observe(options.container);
    eventBus.on(
      "pagesinit",
      () => {
        reader.currentScaleValue = "auto";
        setPages(reader.pagesCount);
      },
      { signal },
    );
    eventBus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => setPage(pageNumber), {
      signal,
    });
    eventBus.on(
      "pagerendered",
      ({ error }: { error?: unknown }) => {
        if (error) fail();
      },
      { signal },
    );
    eventBus.on(
      "updatefindmatchescount",
      ({ matchesCount }: { matchesCount: Matches }) => setMatches(matchesCount),
      { signal },
    );
    eventBus.on(
      "updatefindcontrolstate",
      ({ state, matchesCount }: { state: number; matchesCount: Matches }) => {
        setMatches(state === FindState.PENDING ? undefined : matchesCount);
      },
      { signal },
    );

    let task: ReturnType<typeof getDocument> | undefined;
    async function open() {
      const data = await content.arrayBuffer();
      if (signal.aborted) return;
      task = getDocument({ data, useWorkerFetch: false, BinaryDataFactory: PdfResources });
      const pdf = await task.promise;
      if (signal.aborted) return;
      linkService.setDocument(pdf);
      reader.setDocument(pdf);
      await reader.firstPagePromise;
    }
    void open().catch(() => {
      if (!signal.aborted) fail();
    });
    return () => {
      resize.disconnect();
      abort.abort();
      viewer.current = null;
      reader.setDocument(null);
      void task?.destroy();
    };
  }, [content]);

  function search(value: string, again = false, previous = false) {
    setQuery(value);
    viewer.current?.eventBus.dispatch("find", {
      query: value,
      type: again ? "again" : "",
      findPrevious: previous,
      highlightAll: true,
    });
  }
  return (
    <>
      <div className="relative min-h-0 flex-1">
        {!pages && (
          <output className="absolute inset-0 grid place-items-center">{labels.loading}</output>
        )}
        {/* PDF.js 必须直接监听绝对定位的滚动视口，才能正确计算页码和缩放。 */}
        <ScrollArea
          className="h-full"
          viewportRender={<div ref={container} className="absolute inset-0" />}
        >
          <div className="pdfViewer" />
        </ScrollArea>
      </div>
      <PreviewControls>
        <div className="flex items-center gap-1">
          <PreviewButton
            label={labels.previousPage}
            icon={ArrowLeft01Icon}
            onClick={page > 1 ? () => viewer.current?.previousPage() : undefined}
          />
          <span className="min-w-14 text-center text-xs tabular-nums">
            {pages ? page : "–"} / {pages || "–"}
          </span>
          <PreviewButton
            label={labels.nextPage}
            icon={ArrowRight01Icon}
            onClick={page < pages ? () => viewer.current?.nextPage() : undefined}
          />
          <span className="mx-2 h-5 w-px bg-border" />
          <PreviewButton
            label={labels.zoomOut}
            icon={ZoomOutIcon}
            onClick={() => viewer.current?.decreaseScale()}
          />
          <PreviewButton
            label={labels.zoomIn}
            icon={ZoomInIcon}
            onClick={() => viewer.current?.increaseScale()}
          />
        </div>
        <div className="flex items-center gap-1 sm:ms-4">
          <Input
            className="h-8 w-40"
            type="search"
            aria-label={labels.search}
            placeholder={labels.search}
            disabled={!pages}
            value={query}
            onChange={(e) => search(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                search(query, true, e.shiftKey);
              }
            }}
          />
          {query && matches && (
            <output className="px-1 text-xs tabular-nums">
              {matches.total ? `${matches.current} / ${matches.total}` : labels.noMatches}
            </output>
          )}
          <PreviewButton
            label={labels.previousMatch}
            icon={ArrowUp01Icon}
            onClick={query ? () => search(query, true, true) : undefined}
          />
          <PreviewButton
            label={labels.nextMatch}
            icon={ArrowDown01Icon}
            onClick={query ? () => search(query, true) : undefined}
          />
        </div>
      </PreviewControls>
    </>
  );
}
