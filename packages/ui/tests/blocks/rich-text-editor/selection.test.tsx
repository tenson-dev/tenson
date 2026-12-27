// @vitest-environment happy-dom
import {
  RichTextEditorContent,
  RichTextEditorRoot,
  RichTextEditorToolbar,
  useRichTextEditor,
} from "@tenson/ui/blocks/rich-text-editor";
import { cleanup, render, screen, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act, useEffect } from "react";
import { beforeEach, afterEach, expect, it } from "vitest";

afterEach(cleanup);

let editor: ReturnType<typeof useRichTextEditor>["editor"];

function EditorHandle() {
  const { editor: instance } = useRichTextEditor();
  useEffect(() => {
    editor = instance;
  }, [instance]);
  return null;
}

beforeEach(() => {
  render(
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

async function openDialog(label: string) {
  await userEvent.click(await screen.findByRole("button", { name: label }));
  await act(async () => {
    editor.chain().insertContentAt(1, "New ").setTextSelection(1).run();
  });
}

async function submitAddress(url: string, action: string) {
  const dialog = within(await screen.findByRole("dialog"));
  const input = dialog.getByRole("textbox", { name: /address/i });
  fireEvent.input(input, { target: { value: url } });
  await userEvent.click(dialog.getByRole("button", { name: action }));
}

it("keeps the selected text as the link target across edits while the dialog is open", async () => {
  await act(async () => {
    editor.commands.setTextSelection({ from: 7, to: 12 });
  });
  await openDialog("Link");
  await submitAddress("example.com/tokyo", "Apply link");

  expect(screen.queryByRole("link")?.textContent).toBe("Tokyo");
  expect(screen.queryByRole("link")?.getAttribute("href")).toBe("https://example.com/tokyo");
  expect(editor.getText()).toContain("New Hello Tokyo");
});

it("rejects unsupported link protocols and lets the user correct the address", async () => {
  await act(async () => {
    editor.commands.setTextSelection({ from: 7, to: 12 });
  });
  await openDialog("Link");
  await submitAddress("ftp://example.com/tokyo", "Apply link");

  expect(screen.queryByRole("link")).toBeNull();
  expect(
    within(screen.getByRole("dialog")).getByRole("textbox")?.getAttribute("aria-invalid"),
  ).toBe("true");

  await submitAddress("mailto:tokyo@example.com", "Apply link");
  expect(screen.queryByRole("link")?.getAttribute("href")).toBe("mailto:tokyo@example.com");
  expect(screen.queryByRole("link")?.textContent).toBe("Tokyo");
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
