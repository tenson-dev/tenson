// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { FilePreview } from "@workspace/ui/blocks/file-preview";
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
