import { EMPTY_RICH_TEXT_DOC, type RichTextDoc } from "@workspace/shared";
import { RichTextEditor, RichTextViewer } from "@workspace/ui/components/rich-text-editor";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

const SAMPLE_DOC: RichTextDoc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "标题" }] },
    { type: "paragraph", content: [{ type: "text", text: "<script>alert(1)</script>" }] },
  ],
};

describe("Spec 04-04 — Shared @workspace/ui Tiptap 3 JSON RichTextEditor & RichTextViewer SSR safety", () => {
  it("renders RichTextEditor cleanly under SSR without crashing (immediatelyRender: false)", () => {
    const html = renderToStaticMarkup(
      <RichTextEditor onChange={() => {}} placeholder="请输入公告正文..." value={SAMPLE_DOC} />,
    );
    expect(html).toContain('data-slot="rich-text-editor"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("请输入公告正文...");
    expect(html).not.toContain('type="url"');
  });

  it("renders RichTextViewer cleanly under SSR for populated and empty Tiptap JSON documents", () => {
    const populatedHtml = renderToStaticMarkup(<RichTextViewer content={SAMPLE_DOC} />);
    expect(populatedHtml).toContain('data-slot="rich-text-viewer"');
    expect(populatedHtml).not.toContain("<script>");

    const emptyHtml = renderToStaticMarkup(
      <RichTextViewer content={EMPTY_RICH_TEXT_DOC} emptyText="无内容" />,
    );
    expect(emptyHtml).toContain("无内容");

    const whitespaceHtml = renderToStaticMarkup(
      <RichTextViewer
        content={{
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "   " }] }],
        }}
        emptyText="无内容"
      />,
    );
    expect(whitespaceHtml).toContain("无内容");
  });
});
