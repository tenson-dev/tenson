import {
  EMPTY_RICH_TEXT_DOC,
  extractRichTextPlainText,
  hasMeaningfulRichTextContent,
  type RichTextDoc,
  RichTextValidationError,
  validateAndSanitizeRichTextDoc,
} from "@workspace/shared";
import { describe, expect, it } from "vitest";

describe("Spec 04-04 — Shared Tiptap JSON AST validator & plain-text extractor", () => {
  it("preserves allowed headings, lists, marks, normalized links, code blocks, and clamped table spans while stripping unknown attrs", () => {
    const input = {
      type: "doc",
      attrs: { onclick: "alert(1)" },
      content: [
        {
          type: "heading",
          attrs: { level: 2, style: "color:red" },
          content: [{ type: "text", text: "系统维护通知" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "访问 ", marks: [{ type: "bold", attrs: { onclick: "x" } }] },
            {
              type: "text",
              text: "状态页",
              marks: [
                {
                  type: "link",
                  attrs: {
                    href: "https://status.example.com/v2",
                    target: "_blank",
                    rel: "opener",
                    class: null,
                    onclick: "alert(1)",
                  },
                },
              ],
            },
          ],
        },
        {
          type: "codeBlock",
          attrs: { language: "sql", evil: true },
          content: [{ type: "text", text: "SELECT 1;" }],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: { colspan: 99, rowspan: 1, colwidth: [120] },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "项目" }] }],
                },
              ],
            },
          ],
        },
      ],
    };

    const sanitized = validateAndSanitizeRichTextDoc(input);
    expect(sanitized).toEqual({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "系统维护通知" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "访问 ", marks: [{ type: "bold" }] },
            {
              type: "text",
              text: "状态页",
              marks: [
                {
                  type: "link",
                  attrs: {
                    href: "https://status.example.com/v2",
                    rel: "noopener noreferrer",
                    target: "_blank",
                  },
                },
              ],
            },
          ],
        },
        {
          type: "codeBlock",
          attrs: { language: "sql" },
          content: [{ type: "text", text: "SELECT 1;" }],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: { colspan: 20 },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "项目" }] }],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it("rejects disallowed node types, disallowed mark types, unsafe link protocols, and non-doc roots", () => {
    expect(() => validateAndSanitizeRichTextDoc("<script>alert(1)</script>")).toThrow(
      RichTextValidationError,
    );
    expect(() =>
      validateAndSanitizeRichTextDoc({
        type: "doc",
        content: [{ type: "script", content: [{ type: "text", text: "alert(1)" }] }],
      }),
    ).toThrow(RichTextValidationError);
    expect(() =>
      validateAndSanitizeRichTextDoc({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "hi", marks: [{ type: "rawHtml" }] }],
          },
        ],
      }),
    ).toThrow(RichTextValidationError);
    expect(() =>
      validateAndSanitizeRichTextDoc({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "click",
                marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
              },
            ],
          },
        ],
      }),
    ).toThrow(RichTextValidationError);
    expect(() =>
      validateAndSanitizeRichTextDoc({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "phish",
                marks: [{ type: "link", attrs: { href: "//evil.example/a" } }],
              },
            ],
          },
        ],
      }),
    ).toThrow(RichTextValidationError);
  });

  it("preserves task completion, text alignment and resized columns through notice storage", () => {
    const input: RichTextDoc = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 6, textAlign: "right" },
          content: [{ type: "text", text: "旧公告标题" }],
        },
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [
                {
                  type: "paragraph",
                  attrs: { textAlign: "center" },
                  content: [{ type: "text", text: "已完成" }],
                },
              ],
            },
          ],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  attrs: { colspan: 2, colwidth: [184, 0] },
                  content: [{ type: "paragraph" }],
                },
              ],
            },
          ],
        },
      ],
    };

    expect(validateAndSanitizeRichTextDoc(input)).toEqual(input);
    expect(extractRichTextPlainText(input)).toBe("旧公告标题 已完成");
  });

  it("discards formatting attributes that do not match the editor schema", () => {
    const sanitized = validateAndSanitizeRichTextDoc({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { textAlign: "inherit", style: "color: red" } },
        { type: "taskItem", attrs: { checked: "true" } },
        { type: "tableCell", attrs: { colspan: 2, colwidth: [160] } },
        { type: "tableCell", attrs: { colwidth: [Number.NaN] } },
      ],
    });
    expect(sanitized.content).toEqual([
      { type: "paragraph" },
      { type: "taskItem" },
      { type: "tableCell", attrs: { colspan: 2 } },
      { type: "tableCell" },
    ]);
  });

  it("extracts plain text cleanly across blocks with raw special characters preserved unescaped", () => {
    expect(hasMeaningfulRichTextContent(EMPTY_RICH_TEXT_DOC)).toBe(false);
    const doc: RichTextDoc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "R&D <v2.0>" }] },
        {
          type: "paragraph",
          content: [{ type: "text", text: "<script>literal text</script>" }],
        },
      ],
    };
    expect(extractRichTextPlainText(doc)).toBe("R&D <v2.0> <script>literal text</script>");
    expect(hasMeaningfulRichTextContent(doc)).toBe(true);
  });
});
