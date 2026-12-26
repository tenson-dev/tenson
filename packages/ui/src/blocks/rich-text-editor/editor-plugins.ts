"use client";

import type { Editor } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import { useEffect } from "react";

import { createLimitPlugin } from "./limits";
import type { MediaKind } from "./media";
import { createMediaFilePlugin } from "./media-files";
import type { RichTextEditorLocale } from "./messages";

export const useEditorPlugins = ({
  editor,
  hasMediaFiles,
  insertMediaFiles,
  isEditable,
  locale,
  maxLength,
  maxWords,
}: {
  editor: Editor | null;
  hasMediaFiles: boolean;
  insertMediaFiles: (
    instance: Editor,
    files: readonly File[],
    explicitKind?: MediaKind,
    position?: number,
  ) => void;
  isEditable: boolean;
  locale: RichTextEditorLocale;
  maxLength: number | null;
  maxWords: number | null;
}) => {
  useEffect(() => {
    if (!editor || (maxLength === null && maxWords === null)) {
      return;
    }
    const key = new PluginKey("richTextEditorLimits");
    editor.registerPlugin(createLimitPlugin(key, { locale, maxLength, maxWords }));
    return () => {
      if (!editor.isDestroyed) {
        editor.unregisterPlugin(key);
      }
    };
  }, [editor, locale, maxLength, maxWords]);

  useEffect(() => {
    if (!editor || !isEditable || !hasMediaFiles) {
      return;
    }
    const key = new PluginKey("richTextEditorFiles");
    const plugin = createMediaFilePlugin(key, editor, insertMediaFiles);
    editor.registerPlugin(plugin, (next, existing) => [next, ...existing]);
    return () => {
      if (!editor.isDestroyed) {
        editor.unregisterPlugin(key);
      }
    };
  }, [editor, hasMediaFiles, insertMediaFiles, isEditable]);
};
