"use client";

import { hasMeaningfulRichTextContent, type RichTextDoc } from "@workspace/shared";
import { cn } from "cn";

import {
  RichTextEditorBubbleMenu,
  RichTextEditorDragHandle,
  RichTextEditorSlashMenu,
} from "./rich-text-editor/menus";
import type { RichTextEditorProps } from "./rich-text-editor/root";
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
}

export const RichTextViewer = ({
  content,
  className,
  emptyText = "暂无正文内容",
}: RichTextViewerProps) => {
  if (!content || !hasMeaningfulRichTextContent(content)) {
    return <p className={cn("text-sm text-muted-foreground", className)}>{emptyText}</p>;
  }

  return (
    <div className={cn("min-w-0 text-sm", className)} data-slot="rich-text-viewer">
      <RichTextEditorRoot className="border-0 bg-transparent" readOnly value={content}>
        <RichTextEditorContent />
      </RichTextEditorRoot>
    </div>
  );
};

export { EMPTY_RICH_TEXT_DOC, type RichTextDoc } from "@workspace/shared";
export type { JSONContent } from "@tiptap/core";
export { isSafeMediaSrc, SafeImage } from "./rich-text-editor/media";
export type { RichTextEditorLocale } from "./rich-text-editor/messages";
export type {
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
  RichTextEditorContent,
  RichTextEditorRoot,
  RichTextEditorStatusBar,
  useRichTextEditor,
} from "./rich-text-editor/root";
export { RichTextEditorToolbar, type RichTextEditorToolbarProps } from "./rich-text-editor/toolbar";
