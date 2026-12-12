"use client";

import type { Command, Editor } from "@tiptap/core";
import type { SelectionBookmark, Transaction } from "@tiptap/pm/state";
import { useCallback, useEffect, useRef } from "react";

export function useEditorSelection(editor: Editor, open: boolean) {
  const selection = useRef<SelectionBookmark | null>(null);

  const saveSelection = useCallback(() => {
    selection.current = editor.state.selection.getBookmark();
  }, [editor]);

  // The popover owns focus. Document edits can still move the original range
  // before the user submits the link or media address.
  useEffect(() => {
    if (!open) return;
    const mapSelection = ({ transaction }: { transaction: Transaction }) => {
      selection.current = selection.current?.map(transaction.mapping) ?? null;
    };
    editor.on("transaction", mapSelection);
    return () => {
      editor.off("transaction", mapSelection);
    };
  }, [editor, open]);

  const restoreSelection: Command = ({ tr }) => {
    if (selection.current) tr.setSelection(selection.current.resolve(tr.doc));
    return true;
  };

  return { saveSelection, restoreSelection };
}
