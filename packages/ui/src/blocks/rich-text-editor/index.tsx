"use client";

import type { JSONContent } from "@tiptap/core";
import { cn } from "cn";

import { uiLanguage, useUiLocale } from "../../lib/locale";
import {
  RichTextEditorBubbleMenu,
  RichTextEditorDragHandle,
  RichTextEditorSlashMenu,
} from "./menus";
import { editorMessages, type RichTextEditorLabels } from "./messages";
import type { RichTextDoc, RichTextEditorProps } from "./root";
import { RichTextEditorContent, RichTextEditorRoot, RichTextEditorStatusBar } from "./root";
import { RichTextEditorToolbar } from "./toolbar";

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
export { isSafeMediaSrc, SafeImage } from "./media";
export type { RichTextEditorLabels, RichTextEditorLocale } from "./messages";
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
} from "./root";
export {
  RichTextEditorBubbleMenu,
  RichTextEditorDragHandle,
  RichTextEditorSlashMenu,
} from "./menus";
export {
  EMPTY_RICH_TEXT_DOC,
  RichTextEditorContent,
  RichTextEditorRoot,
  RichTextEditorStatusBar,
  useRichTextEditor,
} from "./root";
export { RichTextEditorToolbar, type RichTextEditorToolbarProps } from "./toolbar";
