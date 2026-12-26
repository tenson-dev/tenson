"use client";

import type { JSONContent } from "@tiptap/core";
import { type ReactNode, type RefObject, createContext, useContext } from "react";

import type { MediaKind, RichTextEditorImageOptions, RichTextEditorVideoOptions } from "./media";
import type { RichTextEditorLabels, RichTextEditorLocale } from "./messages";

export type RichTextEditorLimit = number | Partial<Record<RichTextEditorLocale, number>>;

export interface RichTextEditorProps {
  /** Controlled Tiptap JSON document. External replacements reset undo history. */
  value?: JSONContent;
  /** Initial Tiptap JSON document for uncontrolled mode. */
  defaultValue?: JSONContent;
  /** Called with the updated Tiptap JSON document on edits. */
  onChange?: (value: JSONContent) => void;
  /** Called when invalid external content cannot be parsed by the schema. */
  onContentError?: (error: Error) => void;
  /** Called when the editable surface receives focus. */
  onFocus?: (event: FocusEvent) => void;
  /** Called when the editable surface loses focus. */
  onBlur?: (event: FocusEvent) => void;
  /** Element `id` applied to the editable textbox (auto-inherited inside `<Field>`). */
  id?: string;
  /** Maximum character (grapheme) count, either a number or a per-locale map. */
  maxLength?: RichTextEditorLimit;
  /** Maximum word count (`Intl.Segmenter`), either a number or a per-locale map. */
  maxWords?: RichTextEditorLimit;
  /** Disables editing and interaction (auto-inherited inside `<Field disabled>`). */
  disabled?: boolean;
  /** Marks the editor as invalid (auto-inherited inside `<Field invalid>`). */
  invalid?: boolean;
  /** Accessible description id(s) merged with `<FieldDescription>` / `<FieldError>`. */
  "aria-describedby"?: string;
  /** Accessible label id(s) merged with `<FieldLabel>`. */
  "aria-labelledby"?: string;
  /** Additional CSS classes for the root container. */
  className?: string;
  /** Enables image insertion via external URL (`true`), local upload, or both. */
  image?: RichTextEditorImageOptions;
  /** Accessible name (`aria-label`) for the editor textbox. */
  label?: string;
  /** Locale for formatting and editor labels. Defaults to the page locale. */
  locale?: string;
  labels?: Partial<RichTextEditorLabels>;
  /** Placeholder text displayed when the document is empty. */
  placeholder?: string;
  /** Displays the document as read-only and hides editing controls. */
  readOnly?: boolean;
  /** Enables video insertion via external URL / platform embed (`true`), local upload, or both. */
  video?: RichTextEditorVideoOptions;
}

export interface RichTextEditorRootProps extends RichTextEditorProps {
  children: ReactNode;
}

export interface MediaError {
  extraCount: number;
  file: string;
  reason: "fileTooLarge" | "invalidFile" | "previewFailed";
}

export interface MediaDialogConfig {
  allowEmbed: boolean;
  allowUrl: boolean;
  enabled: boolean;
  hasFile: boolean;
  validateUrl?: (url: string) => boolean;
}

export interface EditorSettings {
  clearMediaError: () => void;
  disabled: boolean;
  hasImage: boolean;
  hasVideo: boolean;
  imageConfig: MediaDialogConfig;
  locale: RichTextEditorLocale;
  messages: RichTextEditorLabels;
  maxLength: number | null;
  maxWords: number | null;
  mediaError: MediaError | null;
  openFilePicker: (kind: MediaKind) => void;
  openMediaDialog: (kind: MediaKind) => void;
  registerLinkOpener: (opener: () => void) => () => void;
  registerMediaOpener: (kind: MediaKind, opener: () => void) => () => void;
  rootRef: RefObject<HTMLDivElement | null>;
  videoConfig: MediaDialogConfig;
}

export const EditorSettingsContext = createContext<EditorSettings | null>(null);

export const useEditorSettings = () => {
  const settings = useContext(EditorSettingsContext);
  if (!settings) {
    throw new Error("Rich text editor parts need a RichTextEditorRoot.");
  }
  return settings;
};

export type RichTextDoc = JSONContent & { type: "doc" };

export const EMPTY_RICH_TEXT_DOC: RichTextDoc = {
  type: "doc",
  content: [{ type: "paragraph" }],
};
