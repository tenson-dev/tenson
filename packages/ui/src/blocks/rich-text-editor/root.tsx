"use client";

import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { Tiptap, useEditor } from "@tiptap/react";
import { cn } from "cn";
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { UiLocaleProvider, uiLanguage, useUiLocale } from "../../lib/locale";
import { useEditorPlugins } from "./editor-plugins";
import { useEditorExtensions } from "./extensions";
import { useResolvedFieldState, buildEditorAttributes } from "./field";
import { handleEditorKeyDown } from "./keyboard";
import { resolveLimit, countWords } from "./limits";
import type { MediaKind } from "./media";
import { useMediaConfigs, collectMediaBatch } from "./media-files";
import { editorMessages } from "./messages";
import {
  type RichTextEditorRootProps,
  type MediaError,
  EMPTY_RICH_TEXT_DOC,
  type EditorSettings,
  EditorSettingsContext,
} from "./settings";

export type {
  RichTextEditorImageOptions,
  RichTextEditorMediaFileOptions,
  RichTextEditorMediaOptions,
  RichTextEditorMediaUrlOptions,
  RichTextEditorVideoOptions,
  RichTextEditorVideoUrlOptions,
} from "./media";

export { useTiptap as useRichTextEditor } from "@tiptap/react";

const toError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

const isValidInitialContent = (content: JSONContent | undefined): content is JSONContent =>
  Boolean(
    content &&
    typeof content === "object" &&
    typeof content.type === "string" &&
    content.type.length > 0,
  );

export const RichTextEditorRoot = ({
  "aria-describedby": ariaDescribedBy,
  "aria-labelledby": ariaLabelledBy,
  children,
  className,
  defaultValue,
  disabled,
  id,
  image,
  invalid,
  label,
  labels,
  locale: requestedLocale,
  maxLength,
  maxWords,
  onBlur,
  onChange,
  onContentError,
  onFocus,
  placeholder,
  readOnly = false,
  value,
  video,
}: RichTextEditorRootProps) => {
  const currentLocale = useUiLocale(requestedLocale);
  const locale = uiLanguage(currentLocale);
  const { isDisabled, isEditable, isInvalid, resolvedDescribedBy, resolvedId, resolvedLabelledBy } =
    useResolvedFieldState({
      ariaDescribedBy,
      ariaLabelledBy,
      disabled,
      id,
      invalid,
      readOnly,
    });
  const normalizedMaxLength = resolveLimit(maxLength, locale);
  const normalizedMaxWords = resolveLimit(maxWords, locale);
  const {
    hasMediaFiles,
    imageAccept,
    imageConfig,
    imageFile,
    videoAccept,
    videoConfig,
    videoFile,
  } = useMediaConfigs(image, video);

  const messages = useMemo(() => ({ ...editorMessages[locale], ...labels }), [locale, labels]);
  const resolvedPlaceholder = placeholder ?? messages.placeholder;
  const mediaFileOptions = useRef({ image: imageFile, video: videoFile });
  const mediaPasteOptions = useRef({ image: imageConfig, video: videoConfig });
  const onContentErrorRef = useRef(onContentError);
  const linkOpeners = useRef(new Set<() => void>());
  const mediaOpeners = useRef<{
    image: Set<() => void>;
    video: Set<() => void>;
  }>({
    image: new Set(),
    video: new Set(),
  });
  const viewLabels = useRef({
    locale,
    placeholder: resolvedPlaceholder,
    task: messages.task,
  });
  const syncedLabels = useRef({
    placeholder: resolvedPlaceholder,
    task: messages.task,
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);
  const [mediaError, setMediaError] = useState<MediaError | null>(null);
  const localChanges = useRef({
    revisions: new WeakMap<JSONContent, number>(),
    emitted: 0,
    acknowledged: 0,
  });
  const initialSource = value ?? defaultValue;
  const initialContentRef = useRef<JSONContent>(
    isValidInitialContent(initialSource) ? initialSource : EMPTY_RICH_TEXT_DOC,
  );

  useEffect(() => {
    mediaFileOptions.current = { image: imageFile, video: videoFile };
  }, [imageFile, videoFile]);

  useEffect(() => {
    mediaPasteOptions.current = { image: imageConfig, video: videoConfig };
  }, [imageConfig, videoConfig]);

  const canPasteMediaUrl = useCallback((kind: MediaKind, url: string, embed = false) => {
    const { allowUrl, allowEmbed, validateUrl } = mediaPasteOptions.current[kind];
    return allowUrl && (!embed || allowEmbed) && (validateUrl?.(url) ?? true);
  }, []);

  useEffect(() => {
    onContentErrorRef.current = onContentError;
  }, [onContentError]);

  const getPlaceholder = useCallback(() => viewLabels.current.placeholder, []);
  const taskLabel = useCallback(
    (node: ProseMirrorNode) => `${viewLabels.current.task}: ${node.textContent}`,
    [],
  );
  const countLocaleWords = useCallback(
    (text: string) => countWords(text, viewLabels.current.locale),
    [],
  );
  const openPrimaryLink = useCallback(() => {
    const [opener] = linkOpeners.current;
    if (!opener) {
      return false;
    }
    opener();
    return true;
  }, []);

  const extensions = useEditorExtensions({
    canPasteMediaUrl,
    countLocaleWords,
    getPlaceholder,
    imageConfig,
    readOnly,
    taskLabel,
    videoConfig,
  });
  const fallbackAriaLabel = resolvedLabelledBy ? undefined : messages.content;
  const resolvedAriaLabel = label ?? fallbackAriaLabel;
  const editorProps = useMemo(
    () => ({
      attributes: buildEditorAttributes({
        ariaDescribedBy: resolvedDescribedBy,
        ariaLabel: resolvedAriaLabel,
        ariaLabelledBy: resolvedLabelledBy,
        disabled: isDisabled,
        id: resolvedId,
        invalid: isInvalid,
        readOnly,
      }),
      handleKeyDown: (view: EditorView, event: KeyboardEvent) =>
        handleEditorKeyDown(view, event, openPrimaryLink),
    }),
    [
      isDisabled,
      isInvalid,
      openPrimaryLink,
      readOnly,
      resolvedAriaLabel,
      resolvedDescribedBy,
      resolvedId,
      resolvedLabelledBy,
    ],
  );

  const editor = useEditor(
    {
      extensions,
      // oxlint-disable-next-line react/refs -- Initial document is fixed once; external updates sync in an effect.
      content: initialContentRef.current,
      editable: isEditable,
      immediatelyRender: false,
      shouldRerenderOnTransaction: false,
      editorProps,
      onBlur: ({ event }) => {
        onBlur?.(event);
      },
      onContentError: ({ error }) => {
        onContentErrorRef.current?.(toError(error));
      },
      onFocus: ({ event }) => {
        onFocus?.(event);
      },
      onUpdate: ({ editor: instance }) => {
        setMediaError((previous) => (previous ? null : previous));
        if (!onChange) {
          return;
        }
        const snapshot = instance.getJSON();
        const changes = localChanges.current;
        changes.emitted += 1;
        changes.revisions.set(snapshot, changes.emitted);
        onChange(snapshot);
      },
    },
    [imageConfig.enabled, videoConfig.enabled],
  );

  useEffect(() => {
    if (!editor || value === undefined) {
      return;
    }
    const changes = localChanges.current;
    const revision = changes.revisions.get(value);
    if (revision !== undefined && revision > changes.acknowledged) {
      // An acknowledged snapshot may arrive after the user has typed more.
      changes.acknowledged = revision;
      return;
    }
    changes.acknowledged = changes.emitted;
    let document: ProseMirrorNode;
    try {
      document = editor.schema.nodeFromJSON(value);
    } catch (error) {
      onContentErrorRef.current?.(toError(error));
      return;
    }
    if (!editor.state.doc.eq(document)) {
      const nextState = EditorState.create({
        doc: document,
        plugins: editor.state.plugins,
      });
      editor.view.updateState(nextState);
      editor.view.dispatch(editor.state.tr);
    }
  }, [editor, value]);

  useEffect(() => {
    if (editor) {
      editor.setEditable(isEditable, false);
      // Editability is an editor option, so toolbar subscriptions need a transaction.
      editor.view.dispatch(editor.state.tr);
    }
  }, [editor, isEditable]);

  useEffect(() => {
    viewLabels.current = {
      locale,
      placeholder: resolvedPlaceholder,
      task: messages.task,
    };
    if (
      syncedLabels.current.placeholder === resolvedPlaceholder &&
      syncedLabels.current.task === messages.task
    ) {
      return;
    }
    syncedLabels.current = {
      placeholder: resolvedPlaceholder,
      task: messages.task,
    };
    // Task checkbox labels and the placeholder belong to the view, outside the document.
    if (editor) {
      editor.createNodeViews();
      editor.view.dispatch(editor.state.tr);
    }
  }, [editor, locale, messages.task, resolvedPlaceholder]);

  const insertMediaFiles = useCallback(
    (instance: Editor, files: readonly File[], explicitKind?: MediaKind, position?: number) => {
      if (!instance.isEditable) {
        return;
      }
      const { mediaError: nextError, nodes } = collectMediaBatch(
        files,
        mediaFileOptions.current,
        explicitKind,
      );
      if (nodes.length > 0) {
        // At the end of a document, ProseMirror may select the last inserted media node.
        instance
          .chain()
          .focus()
          .insertContentAt(position ?? instance.state.selection.to, nodes)
          .run();
      }
      setMediaError(nextError);
    },
    [],
  );

  useEditorPlugins({
    editor,
    hasMediaFiles,
    insertMediaFiles,
    isEditable,
    locale,
    maxLength: normalizedMaxLength,
    maxWords: normalizedMaxWords,
  });

  const selectFiles = (event: ChangeEvent<HTMLInputElement>, kind: MediaKind) => {
    const files = [...(event.currentTarget.files ?? [])];
    event.currentTarget.value = "";
    if (editor && files.length > 0) {
      insertMediaFiles(editor, files, kind);
    }
  };

  const openFilePicker = useCallback((kind: MediaKind) => {
    const input = kind === "image" ? imageInput : videoInput;
    input.current?.click();
  }, []);
  const openMediaDialog = useCallback(
    (kind: MediaKind) => {
      const [opener] = mediaOpeners.current[kind];
      if (opener) {
        opener();
        return;
      }
      openFilePicker(kind);
    },
    [openFilePicker],
  );
  const clearMediaError = useCallback(() => {
    setMediaError(null);
  }, []);
  const registerLinkOpener = useCallback((opener: () => void) => {
    linkOpeners.current.add(opener);
    return () => {
      linkOpeners.current.delete(opener);
    };
  }, []);
  const registerMediaOpener = useCallback((kind: MediaKind, opener: () => void) => {
    const set = mediaOpeners.current[kind];
    set.add(opener);
    return () => {
      set.delete(opener);
    };
  }, []);

  const settings = useMemo<EditorSettings>(
    () => ({
      clearMediaError,
      disabled: isDisabled,
      hasImage: imageConfig.enabled,
      hasVideo: videoConfig.enabled,
      imageConfig,
      locale,
      messages,
      maxLength: normalizedMaxLength,
      maxWords: normalizedMaxWords,
      mediaError,
      openFilePicker,
      openMediaDialog,
      registerLinkOpener,
      registerMediaOpener,
      rootRef,
      videoConfig,
    }),
    [
      clearMediaError,
      imageConfig,
      isDisabled,
      locale,
      messages,
      mediaError,
      normalizedMaxLength,
      normalizedMaxWords,
      openFilePicker,
      openMediaDialog,
      registerLinkOpener,
      registerMediaOpener,
      videoConfig,
    ],
  );

  return (
    <UiLocaleProvider locale={currentLocale}>
      <div
        aria-busy={!editor || undefined}
        className={cn(
          "min-w-0 rounded-xl border border-border bg-background font-sans text-foreground",
          "data-invalid:border-destructive data-disabled:cursor-not-allowed data-disabled:bg-muted data-disabled:opacity-65",
          className,
        )}
        data-disabled={isDisabled || undefined}
        data-invalid={isInvalid || undefined}
        data-readonly={readOnly || undefined}
        data-slot="rich-text-editor"
        ref={rootRef}
      >
        {editor ? (
          <EditorSettingsContext.Provider value={settings}>
            <Tiptap editor={editor}>{children}</Tiptap>
            {imageFile && isEditable && (
              <input
                accept={imageAccept}
                aria-label={messages.image}
                hidden
                multiple
                onChange={(event) => selectFiles(event, "image")}
                ref={imageInput}
                type="file"
              />
            )}
            {videoFile && isEditable && (
              <input
                accept={videoAccept}
                aria-label={messages.video}
                hidden
                multiple
                onChange={(event) => selectFiles(event, "video")}
                ref={videoInput}
                type="file"
              />
            )}
          </EditorSettingsContext.Provider>
        ) : (
          <output
            aria-label={messages.loading}
            className="block min-h-64 px-4 py-3 text-sm text-muted-foreground"
          >
            {readOnly ? messages.loading : resolvedPlaceholder}
          </output>
        )}
      </div>
    </UiLocaleProvider>
  );
};

export {
  type RichTextEditorLimit,
  type RichTextEditorProps,
  type RichTextEditorRootProps,
  type MediaDialogConfig,
  useEditorSettings,
  type RichTextDoc,
  EMPTY_RICH_TEXT_DOC,
} from "./settings";

export { RichTextEditorContent, RichTextEditorStatusBar } from "./content";
