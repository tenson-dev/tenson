import { FilePreview } from "@tenson/ui/blocks/file-preview";
// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("keeps text literal and lets the reader move to another file without downloading", async () => {
  const agent = createAgent();
  const onNext = vi.fn();
  const onDownload = vi.fn();
  render(
    <FilePreview
      locale="zh-CN"
      name="a.txt"
      size="17 B"
      kind="text"
      content={new Blob(["<b>001</b>"])}
      onClose={vi.fn()}
      onRetry={vi.fn()}
      onNext={onNext}
      onDownload={onDownload}
    />,
  );
  const text = await screen.findByText("<b>001</b>");
  expect(
    agent
      .snapshot()
      .some((entry) => entry.component === "dialog" && entry.label?.includes("a.txt")),
  ).toBe(true);
  fireEvent.keyDown(text, { key: "ArrowRight" });
  expect(onNext).toHaveBeenCalledOnce();
  expect(onDownload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "下载文件" }));
  expect(onDownload).toHaveBeenCalledOnce();
});

it("allows a failed preview to be retried without downloading the file", () => {
  const onRetry = vi.fn();
  render(
    <FilePreview
      locale="en-US"
      name="a.csv"
      size="40 B"
      kind="csv"
      failed
      onRetry={onRetry}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("Could not preview this file");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(onRetry).toHaveBeenCalledOnce();
});

it("labels the image and its controls, then replaces them with retry on decode failure", async () => {
  const retry = vi.fn();
  render(
    <FilePreview
      locale="en-US"
      kind="image"
      name="map.png"
      size="32 B"
      content={new Blob(["bad"])}
      onClose={vi.fn()}
      onRetry={retry}
    />,
  );
  const image = await screen.findByAltText("map.png");
  for (const name of ["Zoom out", "Actual size", "Zoom in", "Rotate clockwise", "Reset view"]) {
    expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false);
  }
  fireEvent.error(image);
  expect((await screen.findByRole("alert")).textContent).toContain("Could not preview this file");
  expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledOnce();
});

it("replaces CSV loading with numbered columns and preserves leading zeros", async () => {
  const result = Promise.withResolvers<string[][]>();
  vi.stubGlobal(
    "Worker",
    class {
      onmessage!: (event: MessageEvent) => void;
      async postMessage(content: Blob) {
        const rows = await result.promise;
        this.onmessage(
          new MessageEvent("message", {
            data: (await content.text()) === "001,Tokyo" ? rows : null,
          }),
        );
      }
      terminate() {}
    },
  );
  try {
    render(
      <FilePreview
        locale="en-US"
        kind="csv"
        name="cities.csv"
        size="9 B"
        content={new Blob(["001,Tokyo"])}
        onClose={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("Loading preview…");
    result.resolve([["001", "Tokyo"]]);
    await screen.findByRole("table");
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["1", "2"]);
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["001", "Tokyo"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

// Happy DOM has no PDF canvas. Drive page events through PDF.js's viewer boundary.
const pdf = vi.hoisted(() => vi.fn());
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  AnnotationMode: { ENABLE: 1 },
  getDocument: pdf,
}));
vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => ({
  EventBus: class extends EventTarget {
    on(name: string, listener: EventListener) {
      this.addEventListener(name, listener);
    }
  },
  PDFLinkService: class {
    setViewer() {}
    setDocument() {}
  },
  PDFFindController: class {},
  PDFViewer: class {
    eventBus: EventTarget;
    pagesCount = 2;
    constructor({ eventBus }: { eventBus: EventTarget }) {
      this.eventBus = eventBus;
    }
    setDocument(doc: unknown) {
      if (doc) this.eventBus.dispatchEvent(new Event("pagesinit"));
    }
    nextPage() {
      this.eventBus.dispatchEvent(Object.assign(new Event("pagechanging"), { pageNumber: 2 }));
    }
  },
}));
it("enables PDF search and page navigation only after the document loads", async () => {
  const loading = Promise.withResolvers<object>();
  pdf.mockReturnValueOnce({ promise: loading.promise, destroy: vi.fn() });
  render(
    <FilePreview
      locale="en-US"
      kind="pdf"
      name="guide.pdf"
      size="12 B"
      content={new Blob(["%PDF"])}
      onClose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );
  const search = await screen.findByRole<HTMLInputElement>(
    "searchbox",
    { name: "Search PDF" },
    { timeout: 4000 },
  );
  expect(search.disabled).toBe(true);
  const next = screen.getByRole<HTMLButtonElement>("button", { name: "Next page" });
  expect(next.disabled).toBe(true);
  await act(async () => loading.resolve({}));
  await waitFor(() => expect(search.disabled).toBe(false));
  expect(next.disabled).toBe(false);
  fireEvent.click(next);
  expect(screen.getByText("2 / 2").textContent).toBe("2 / 2");
  expect(next.disabled).toBe(true);
});
