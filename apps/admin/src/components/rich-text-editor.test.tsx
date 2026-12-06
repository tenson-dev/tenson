import { EMPTY_RICH_TEXT_DOC, type RichTextDoc } from "@workspace/shared";
import { NumberInput } from "@workspace/ui/components/number-input";
import { PasswordInput } from "@workspace/ui/components/password-input";
import {
  isSafeMediaSrc,
  RichTextEditor,
  RichTextViewer,
  SafeImage,
} from "@workspace/ui/components/rich-text-editor";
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

  it("blocks SVG data URIs in isSafeMediaSrc and gates SafeImage Markdown input rules via canPasteUrl", () => {
    expect(isSafeMediaSrc("https://example.com/logo.png", "image")).toBe(true);
    expect(isSafeMediaSrc("/assets/logo.png", "image")).toBe(true);
    expect(isSafeMediaSrc("data:image/png;base64,iVBORw0KGgo=", "image")).toBe(true);
    expect(isSafeMediaSrc("data:image/webp;base64,UklGRg==", "image")).toBe(true);
    expect(isSafeMediaSrc("data:image/svg+xml,<svg onload=alert(1)>", "image")).toBe(false);
    expect(isSafeMediaSrc("data:image/svg+xml;base64,PHN2Zz4=", "image")).toBe(false);
    expect(isSafeMediaSrc("javascript:alert(1)", "image")).toBe(false);

    // Verify SafeImage overrides addInputRules and respects canPasteUrl gating.
    const disabledExt = SafeImage.configure({ canPasteUrl: () => false });
    const enabledExt = SafeImage.configure({
      canPasteUrl: (url) => url.startsWith("https://cdn.example.com/"),
    });

    const getRules = (ext: typeof disabledExt) => {
      const addInputRules = ext.config.addInputRules as
        | ((this: { options: typeof ext.options; type: unknown }) => Array<{
            find: RegExp;
            handler: unknown;
          }>)
        | undefined;
      return addInputRules
        ? addInputRules.call({ options: ext.options, type: { name: "image" } })
        : [];
    };

    const disabledRules = getRules(disabledExt);
    expect(disabledRules.length).toBe(1);
    const sampleMatch = "![logo](https://cdn.example.com/a.png)".match(disabledRules[0]!.find);
    expect(sampleMatch).not.toBeNull();

    // Tiptap nodeInputRule stores getAttributes inside the handler closure; verify parseHTML gating too.
    const parseHtml = disabledExt.config.parseHTML as unknown as (this: {
      options: typeof disabledExt.options;
    }) => Array<{ getAttrs?: (el: { getAttribute: (name: string) => string | null }) => unknown }>;
    const disabledParseRules = parseHtml.call({ options: disabledExt.options });
    const fakeEl = (src: string) => ({
      getAttribute: (name: string) => (name === "src" ? src : null),
    });
    expect(disabledParseRules[0]!.getAttrs!(fakeEl("https://cdn.example.com/a.png"))).toBe(false);

    const enabledParseRules = parseHtml.call({ options: enabledExt.options });
    expect(enabledParseRules[0]!.getAttrs!(fakeEl("https://cdn.example.com/a.png"))).toMatchObject({
      src: "https://cdn.example.com/a.png",
    });
    expect(enabledParseRules[0]!.getAttrs!(fakeEl("https://evil.example.com/a.png"))).toBe(false);
    expect(enabledParseRules[0]!.getAttrs!(fakeEl("data:image/svg+xml,<svg/>"))).toBe(false);
  });

  it("synchronizes inputId to aria-controls on PasswordInput and NumberInput and forwards autoComplete", () => {
    const passwordHtml = renderToStaticMarkup(
      <PasswordInput
        autoComplete="new-password"
        inputId="user-create-password"
        onValueChange={() => {}}
        value=""
      />,
    );
    expect(passwordHtml).toContain('id="user-create-password"');
    expect(passwordHtml).toContain('aria-controls="user-create-password"');
    expect(passwordHtml).toContain('autoComplete="new-password"');

    const numberHtml = renderToStaticMarkup(
      <NumberInput
        controls="stacked"
        inputId="dept-create-sort"
        min={0}
        onValueChange={() => {}}
        value={0}
      />,
    );
    expect(numberHtml).toContain('id="dept-create-sort"');
    expect(numberHtml).toContain('aria-controls="dept-create-sort"');
  });
});
