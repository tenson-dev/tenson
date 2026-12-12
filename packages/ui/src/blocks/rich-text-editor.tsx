"use client";

import type { JSONContent } from "@tiptap/core";
import { cn } from "cn";

import { uiLanguage, useUiLocale } from "../lib/locale";
import {
  RichTextEditorBubbleMenu,
  RichTextEditorDragHandle,
  RichTextEditorSlashMenu,
} from "./rich-text-editor/menus";
import { editorMessages, type RichTextEditorLabels } from "./rich-text-editor/messages";
import type { RichTextDoc, RichTextEditorProps } from "./rich-text-editor/root";
import {
  RichTextEditorContent,
  RichTextEditorRoot,
  RichTextEditorStatusBar,
} from "./rich-text-editor/root";
import { RichTextEditorToolbar } from "./rich-text-editor/toolbar";

export const RichTextEditor = (props: RichTextEditorProps) => (
  <RichTextEditorRoot {...props}>
    <RichTextEditorToolbar />
    <RichTextEditorContent />
    <RichTextEditorBubbleMenu />
    <RichTextEditorSlashMenu />
    <RichTextEditorDragHandle />
    <RichTextEditorStatusBar />
  </RichTextEditorRoot>
);

export interface RichTextViewerProps {
  content: RichTextDoc | null | undefined;
  className?: string;
  emptyText?: string;
  locale?: string;
  labels?: Partial<RichTextEditorLabels>;
}

// SSR 时还没有编辑器实例，首屏和挂载后都根据同一份 JSON 判断空态。
function hasVisibleText(node: JSONContent): boolean {
  if (node.type === "text") return Boolean(node.text?.trim());
  return node.content?.some(hasVisibleText) ?? false;
}

export const RichTextViewer = ({
  content,
  className,
  emptyText,
  labels,
  locale,
}: RichTextViewerProps) => {
  const currentLocale = useUiLocale(locale);
  if (content?.type !== "doc" || !hasVisibleText(content)) {
    return (
      <p className={cn("text-sm text-muted-foreground", className)}>
        {emptyText ?? labels?.empty ?? editorMessages[uiLanguage(currentLocale)].empty}
      </p>
    );
  }

  return (
    <div className={cn("min-w-0 text-sm", className)} data-slot="rich-text-viewer">
      <RichTextEditorRoot
        className="border-0 bg-transparent"
        labels={labels}
        locale={currentLocale}
        readOnly
        value={content}
      >
        <RichTextEditorContent />
      </RichTextEditorRoot>
    </div>
  );
};

export type { JSONContent } from "@tiptap/core";
export { isSafeMediaSrc, SafeImage } from "./rich-text-editor/media";
export type { RichTextEditorLabels, RichTextEditorLocale } from "./rich-text-editor/messages";
export type {
  RichTextDoc,
  RichTextEditorImageOptions,
  RichTextEditorLimit,
  RichTextEditorMediaFileOptions,
  RichTextEditorMediaOptions,
  RichTextEditorMediaUrlOptions,
  RichTextEditorProps,
  RichTextEditorRootProps,
  RichTextEditorVideoOptions,
  RichTextEditorVideoUrlOptions,
} from "./rich-text-editor/root";
export {
  RichTextEditorBubbleMenu,
  RichTextEditorDragHandle,
  RichTextEditorSlashMenu,
} from "./rich-text-editor/menus";
export {
  EMPTY_RICH_TEXT_DOC,
  RichTextEditorContent,
  RichTextEditorRoot,
  RichTextEditorStatusBar,
  useRichTextEditor,
} from "./rich-text-editor/root";
export { RichTextEditorToolbar, type RichTextEditorToolbarProps } from "./rich-text-editor/toolbar";
