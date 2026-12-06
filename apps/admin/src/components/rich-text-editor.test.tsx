import { RichTextEditor, RichTextViewer } from "@workspace/ui/components/rich-text-editor";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

describe("Spec 04-04 — Shared @workspace/ui Tiptap 3 RichTextEditor & RichTextViewer SSR safety", () => {
  it("renders RichTextEditor cleanly under SSR without crashing (immediatelyRender: false)", () => {
    const html = renderToStaticMarkup(
      <RichTextEditor onChange={() => {}} placeholder="请输入公告正文..." value="<p>测试</p>" />,
    );
    expect(html).toContain('data-slot="rich-text-editor"');
    expect(html).toContain('role="toolbar"');
    expect(html).toContain("请输入公告正文...");
    expect(html).not.toContain('type="url"');
  });

  it("renders RichTextViewer cleanly under SSR for populated, whitespace, and empty Tiptap HTML without dangerouslySetInnerHTML", () => {
    const populatedHtml = renderToStaticMarkup(
      <RichTextViewer content="<h2>标题</h2><script>alert(1)</script>" />,
    );
    expect(populatedHtml).toContain('data-slot="rich-text-viewer"');
    expect(populatedHtml).not.toContain("<script>");

    const emptyHtml = renderToStaticMarkup(<RichTextViewer content="   " emptyText="无内容" />);
    expect(emptyHtml).toContain("无内容");

    const emptyParagraphHtml = renderToStaticMarkup(
      <RichTextViewer content="<p></p><p><br /></p>" emptyText="无内容" />,
    );
    expect(emptyParagraphHtml).toContain("无内容");
  });
});
