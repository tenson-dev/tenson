// @vitest-environment happy-dom
import {
  RichTextEditorContent,
  RichTextEditorRoot,
  RichTextEditorToolbar,
  useRichTextEditor,
} from "@workspace/ui/blocks/rich-text-editor";
import { act, useEffect } from "react";
import type { Root } from "react-dom/client";
import { beforeEach, expect, it } from "vitest";

import { createTestRoot } from "../../support/dom";

let container: HTMLDivElement;
let root: Root;
let editor: ReturnType<typeof useRichTextEditor>["editor"];

function EditorHandle() {
  const { editor: instance } = useRichTextEditor();
  useEffect(() => {
    editor = instance;
  }, [instance]);
  return null;
}

beforeEach(async () => {
  ({ container, root } = createTestRoot());
  await act(async () => {
    root.render(
      <RichTextEditorRoot
        defaultValue={{
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Hello Tokyo" }] },
            { type: "paragraph", content: [{ type: "text", text: "Osaka" }] },
          ],
        }}
        image
        label="Locations"
        locale="en-US"
      >
        <RichTextEditorToolbar />
        <RichTextEditorContent />
        <EditorHandle />
      </RichTextEditorRoot>,
    );
  });
});

async function openDialog(label: string) {
  await act(async () => {
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
  });
  await act(async () => {
    editor.chain().insertContentAt(1, "New ").setTextSelection(1).run();
  });
}

async function submitAddress(url: string, action: string) {
  const input = document.querySelector<HTMLInputElement>('input[inputmode="url"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, url);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const button = Array.from(document.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === action,
  );
  await act(async () => button!.click());
}

it("keeps the selected text as the link target across edits while the dialog is open", async () => {
  await act(async () => {
    editor.commands.setTextSelection({ from: 7, to: 12 });
  });
  await openDialog("Link");
  await submitAddress("example.com/tokyo", "Apply link");

  expect(container.querySelector("a")?.textContent).toBe("Tokyo");
  expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/tokyo");
  expect(editor.getText()).toContain("New Hello Tokyo");
});

it("rejects unsupported link protocols and lets the user correct the address", async () => {
  await act(async () => {
    editor.commands.setTextSelection({ from: 7, to: 12 });
  });
  await openDialog("Link");
  await submitAddress("ftp://example.com/tokyo", "Apply link");

  expect(container.querySelector("a")).toBeNull();
  expect(document.querySelector('input[inputmode="url"]')?.getAttribute("aria-invalid")).toBe(
    "true",
  );

  await submitAddress("mailto:tokyo@example.com", "Apply link");
  expect(container.querySelector("a")?.getAttribute("href")).toBe("mailto:tokyo@example.com");
  expect(container.querySelector("a")?.textContent).toBe("Tokyo");
});

it("inserts an image at the saved cursor after earlier text changes", async () => {
  await act(async () => {
    editor.commands.setTextSelection(12);
  });
  await openDialog("Insert image");
  await submitAddress("https://example.com/tokyo.png", "Insert image");

  const content = editor.getJSON().content;
  expect(content?.map((block) => block.type)).toEqual(["paragraph", "image", "paragraph"]);
  expect(content?.[1]?.attrs?.src).toBe("https://example.com/tokyo.png");
});
