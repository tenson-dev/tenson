"use client";

import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { AnyExtension, Editor, JSONContent } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { TextAlign } from "@tiptap/extension-text-align";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { Tiptap, useEditor, useTiptapState } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { useFieldControl } from "@ui-sdk/react/field";
import { normalizeSafeRichTextUrl } from "@workspace/shared";
import { cn } from "cn";
import type { ChangeEvent, ComponentPropsWithoutRef, ReactNode, RefObject } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { UiLocaleProvider, uiLanguage, useUiLocale } from "../../lib/locale";
import type {
  MediaKind,
  RichTextEditorImageOptions,
  RichTextEditorMediaFileOptions,
  RichTextEditorVideoOptions,
} from "./media";
import {
  isSafeMediaSrc,
  normalizeImageConfig,
  normalizeVideoConfig,
  SafeImage,
  Video,
} from "./media";
import { editorMessages, type RichTextEditorLabels, type RichTextEditorLocale } from "./messages";

export type {
  RichTextEditorImageOptions,
  RichTextEditorMediaFileOptions,
  RichTextEditorMediaOptions,
  RichTextEditorMediaUrlOptions,
  RichTextEditorVideoOptions,
  RichTextEditorVideoUrlOptions,
} from "./media";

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

interface MediaError {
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

interface EditorSettings {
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

const EditorSettingsContext = createContext<EditorSettings | null>(null);

export const useEditorSettings = () => {
  const settings = useContext(EditorSettingsContext);
  if (!settings) {
    throw new Error("Rich text editor parts need a RichTextEditorRoot.");
  }
  return settings;
};

export { useTiptap as useRichTextEditor } from "@tiptap/react";

const DEFAULT_DOCUMENT: JSONContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const wordSegmenters: Record<RichTextEditorLocale, Intl.Segmenter> = {
  en: new Intl.Segmenter("en", { granularity: "word" }),
  ja: new Intl.Segmenter("ja", { granularity: "word" }),
  zh: new Intl.Segmenter("zh", { granularity: "word" }),
};

const countGraphemes = (text: string) => {
  let count = 0;
  for (const _segment of segmenter.segment(text)) {
    count += 1;
  }
  return count;
};

const countWords = (text: string, locale: RichTextEditorLocale) => {
  let count = 0;
  for (const segment of wordSegmenters[locale].segment(text)) {
    if (segment.isWordLike) {
      count += 1;
    }
  }
  return count;
};

const countNodeCharacters = (node: ProseMirrorNode) =>
  countGraphemes(node.textBetween(0, node.content.size, undefined, " "));

const countNodeWords = (node: ProseMirrorNode, locale: RichTextEditorLocale) =>
  countWords(node.textBetween(0, node.content.size, " ", " "), locale);

const docCharacterCounts = new WeakMap<ProseMirrorNode, number>();
const docWordCounts = new WeakMap<ProseMirrorNode, Partial<Record<RichTextEditorLocale, number>>>();

const getDocumentCharacterCount = (editor: Editor) => {
  const { doc } = editor.state;
  const cached = docCharacterCounts.get(doc);
  if (cached !== undefined) {
    return cached;
  }
  const count = editor.storage.characterCount.characters();
  docCharacterCounts.set(doc, count);
  return count;
};

const getDocumentWordCount = (editor: Editor, locale: RichTextEditorLocale) => {
  const { doc } = editor.state;
  const cachedByLocale = docWordCounts.get(doc);
  const cached = cachedByLocale?.[locale];
  if (cached !== undefined) {
    return cached;
  }
  const count = editor.storage.characterCount.words();
  if (cachedByLocale) {
    cachedByLocale[locale] = count;
  } else {
    docWordCounts.set(doc, { [locale]: count });
  }
  return count;
};

const getFileError = (file: File, options: RichTextEditorMediaFileOptions) => {
  if (file.size === 0 || !options.accept.includes(file.type)) {
    return "invalidFile" as const;
  }
  if (options.maxBytes !== undefined && file.size > options.maxBytes) {
    return "fileTooLarge" as const;
  }
  return null;
};

const resolveFileKind = (
  file: File,
  options: {
    image?: RichTextEditorMediaFileOptions;
    video?: RichTextEditorMediaFileOptions;
  },
): MediaKind | null => {
  if (options.image?.accept.includes(file.type)) {
    return "image";
  }
  if (options.video?.accept.includes(file.type)) {
    return "video";
  }
  if (file.type.startsWith("video/") && options.video) {
    return "video";
  }
  if (file.type.startsWith("image/") && options.image) {
    return "image";
  }
  return null;
};

const toError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

const isValidInitialContent = (content: JSONContent | undefined): content is JSONContent =>
  Boolean(
    content &&
    typeof content === "object" &&
    typeof content.type === "string" &&
    content.type.length > 0,
  );

const moveTopLevelBlock = (view: EditorView, direction: "up" | "down"): boolean => {
  if (!view.editable) {
    return false;
  }
  const { doc, selection } = view.state;
  const isTopNodeSelection = selection instanceof NodeSelection && selection.$from.depth === 0;

  let blockIndex: number;
  let blockPos: number;

  if (isTopNodeSelection) {
    blockIndex = selection.$from.index(0);
    blockPos = selection.from;
  } else {
    if (selection.$from.depth < 1 || selection.$from.index(0) !== selection.$to.index(0)) {
      return false;
    }
    blockIndex = selection.$from.index(0);
    blockPos = selection.$from.before(1);
  }

  const targetIndex = direction === "up" ? blockIndex - 1 : blockIndex + 1;
  if (targetIndex < 0 || targetIndex >= doc.childCount) {
    return false;
  }

  const currentNode = doc.child(blockIndex);
  const adjacentNode = doc.child(targetIndex);
  const { tr } = view.state;

  let delta: number;
  let nextBlockPos: number;

  if (direction === "up") {
    const prevPos = blockPos - adjacentNode.nodeSize;
    tr.replaceWith(prevPos, blockPos + currentNode.nodeSize, [currentNode, adjacentNode]);
    delta = -adjacentNode.nodeSize;
    nextBlockPos = prevPos;
  } else {
    const nextEnd = blockPos + currentNode.nodeSize + adjacentNode.nodeSize;
    tr.replaceWith(blockPos, nextEnd, [adjacentNode, currentNode]);
    delta = adjacentNode.nodeSize;
    nextBlockPos = blockPos + adjacentNode.nodeSize;
  }

  const nextSelection = isTopNodeSelection
    ? NodeSelection.create(tr.doc, nextBlockPos)
    : TextSelection.create(tr.doc, selection.anchor + delta, selection.head + delta);
  closeHistory(tr).setSelection(nextSelection).scrollIntoView();
  view.dispatch(tr);
  return true;
};

const resolveLimit = (
  limit: RichTextEditorLimit | undefined,
  locale: RichTextEditorLocale,
): number | null => {
  const raw = typeof limit === "number" ? limit : limit?.[locale];
  return raw !== undefined && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : null;
};

const stringAttr = (
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined => {
  const entry = record?.[key];
  return typeof entry === "string" ? entry : undefined;
};

interface EditorAttributeOptions {
  ariaDescribedBy?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  disabled: boolean;
  id?: string;
  invalid: boolean;
  readOnly: boolean;
}

const buildEditorAttributes = ({
  ariaDescribedBy,
  ariaLabel,
  ariaLabelledBy,
  disabled,
  id,
  invalid,
  readOnly,
}: EditorAttributeOptions): Record<string, string> => {
  const attributes: Record<string, string> = {
    class: "tiptap-content",
    role: "textbox",
    "aria-multiline": "true",
    "aria-readonly": String(readOnly),
  };
  if (id) {
    attributes.id = id;
  }
  if (ariaLabel) {
    attributes["aria-label"] = ariaLabel;
  }
  if (ariaLabelledBy) {
    attributes["aria-labelledby"] = ariaLabelledBy;
  }
  if (ariaDescribedBy) {
    attributes["aria-describedby"] = ariaDescribedBy;
  }
  if (disabled) {
    attributes["aria-disabled"] = "true";
    attributes.tabindex = "-1";
  }
  if (invalid) {
    attributes["aria-invalid"] = "true";
  }
  return attributes;
};

const isBlockMoveShortcut = (event: KeyboardEvent) =>
  event.altKey &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  (event.key === "ArrowUp" || event.key === "ArrowDown");

const isLinkShortcut = (event: KeyboardEvent) =>
  (event.metaKey || event.ctrlKey) &&
  !event.altKey &&
  !event.shiftKey &&
  event.key.toLowerCase() === "k";

const handleEditorKeyDown = (view: EditorView, event: KeyboardEvent, openLink: () => boolean) => {
  if (event.isComposing || view.composing) {
    return false;
  }
  if (
    isBlockMoveShortcut(event) &&
    moveTopLevelBlock(view, event.key === "ArrowUp" ? "up" : "down")
  ) {
    event.preventDefault();
    return true;
  }
  if (isLinkShortcut(event) && openLink()) {
    event.preventDefault();
    return true;
  }
  return false;
};

const allowsCharacterLimit = (
  nextDoc: ProseMirrorNode,
  prevDoc: ProseMirrorNode,
  limit: number,
) => {
  const nextCount = countNodeCharacters(nextDoc);
  if (nextCount <= limit) {
    return true;
  }
  const prevCount = countNodeCharacters(prevDoc);
  return prevCount > limit && nextCount <= prevCount;
};

const allowsWordLimit = (
  nextDoc: ProseMirrorNode,
  prevDoc: ProseMirrorNode,
  limit: number,
  locale: RichTextEditorLocale,
) => {
  const nextWords = countNodeWords(nextDoc, locale);
  if (nextWords <= limit) {
    return true;
  }
  const prevWords = countNodeWords(prevDoc, locale);
  if (prevWords <= limit || nextWords > prevWords) {
    return false;
  }
  if (nextWords < prevWords) {
    return true;
  }
  return countNodeCharacters(nextDoc) <= countNodeCharacters(prevDoc);
};

const createLimitPlugin = (
  key: PluginKey,
  options: {
    locale: RichTextEditorLocale;
    maxLength: number | null;
    maxWords: number | null;
  },
) =>
  new Plugin({
    key,
    filterTransaction: (transaction, state) => {
      if (!transaction.docChanged) {
        return true;
      }
      if (
        options.maxLength !== null &&
        !allowsCharacterLimit(transaction.doc, state.doc, options.maxLength)
      ) {
        return false;
      }
      if (
        options.maxWords !== null &&
        !allowsWordLimit(transaction.doc, state.doc, options.maxWords, options.locale)
      ) {
        return false;
      }
      return true;
    },
  });

const collectMediaBatch = (
  files: readonly File[],
  media: {
    image?: RichTextEditorMediaFileOptions;
    video?: RichTextEditorMediaFileOptions;
  },
  explicitKind?: MediaKind,
) => {
  const nodes: JSONContent[] = [];
  const errors: Omit<MediaError, "extraCount">[] = [];

  for (const file of files) {
    const kind = explicitKind ?? resolveFileKind(file, media);
    const options = kind ? media[kind] : undefined;
    if (!(kind && options)) {
      errors.push({ file: file.name, reason: "invalidFile" });
      continue;
    }
    const reason = getFileError(file, options);
    if (reason) {
      errors.push({ file: file.name, reason });
      continue;
    }
    try {
      const src = options.preview(file);
      if (!isSafeMediaSrc(src, kind)) {
        errors.push({ file: file.name, reason: "previewFailed" });
        continue;
      }
      const attrs = kind === "image" ? { src, alt: file.name } : { src };
      nodes.push({ type: kind, attrs });
    } catch {
      errors.push({ file: file.name, reason: "previewFailed" });
    }
  }

  const [firstError] = errors;
  const mediaError: MediaError | null = firstError
    ? { ...firstError, extraCount: errors.length - 1 }
    : null;
  return { mediaError, nodes };
};

const useResolvedFieldState = ({
  ariaDescribedBy,
  ariaLabelledBy,
  disabled,
  id,
  invalid,
  readOnly,
}: {
  ariaDescribedBy?: string;
  ariaLabelledBy?: string;
  disabled?: boolean;
  id?: string;
  invalid?: boolean;
  readOnly: boolean;
}) => {
  const field = useFieldControl({ id });
  const fieldProps = field?.props({
    id,
    "aria-describedby": ariaDescribedBy,
    "aria-labelledby": ariaLabelledBy,
  }) as Record<string, unknown> | undefined;

  const isDisabled = disabled ?? field?.disabled ?? false;
  const isInvalid = invalid ?? fieldProps?.["aria-invalid"] === "true";
  const isEditable = !(readOnly || isDisabled);

  return {
    isDisabled,
    isEditable,
    isInvalid,
    resolvedDescribedBy: stringAttr(fieldProps, "aria-describedby") ?? ariaDescribedBy,
    resolvedId: stringAttr(fieldProps, "id") ?? id,
    resolvedLabelledBy: stringAttr(fieldProps, "aria-labelledby") ?? ariaLabelledBy,
  };
};

const createMediaFilePlugin = (
  key: PluginKey,
  editor: Editor,
  onFiles: (
    instance: Editor,
    files: readonly File[],
    explicitKind?: MediaKind,
    position?: number,
  ) => void,
) =>
  new Plugin({
    key,
    props: {
      handleDrop: (view, event) => {
        if (event.dataTransfer?.types.includes("application/x-prosemirror-slice")) {
          return false;
        }
        const files = [...(event.dataTransfer?.files ?? [])];
        if (files.length === 0) {
          return false;
        }
        const dropPosition = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        event.preventDefault();
        event.stopPropagation();
        onFiles(editor, files, undefined, dropPosition?.pos);
        return true;
      },
      handlePaste: (_view, event) => {
        const files = [...(event.clipboardData?.files ?? [])];
        if (files.length === 0) {
          return false;
        }
        // A clipboard image can arrive as both a File and HTML for the same image.
        event.preventDefault();
        event.stopPropagation();
        onFiles(editor, files);
        return true;
      },
    },
  });

const useEditorPlugins = ({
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

const useMediaConfigs = (
  image: RichTextEditorImageOptions | undefined,
  video: RichTextEditorVideoOptions | undefined,
) => {
  const normalizedImage = useMemo(() => normalizeImageConfig(image), [image]);
  const normalizedVideo = useMemo(() => normalizeVideoConfig(video), [video]);
  const imageFile = normalizedImage.file ?? undefined;
  const videoFile = normalizedVideo.file ?? undefined;

  const imageConfig = useMemo<MediaDialogConfig>(
    () => ({
      allowEmbed: false,
      allowUrl: normalizedImage.allowUrl,
      enabled: normalizedImage.enabled,
      hasFile: Boolean(normalizedImage.file),
      validateUrl: normalizedImage.validateUrl,
    }),
    [normalizedImage],
  );
  const videoConfig = useMemo<MediaDialogConfig>(
    () => ({
      allowEmbed: normalizedVideo.allowEmbed,
      allowUrl: normalizedVideo.allowUrl,
      enabled: normalizedVideo.enabled,
      hasFile: Boolean(normalizedVideo.file),
      validateUrl: normalizedVideo.validateUrl,
    }),
    [normalizedVideo],
  );

  return {
    hasMediaFiles: Boolean(imageFile || videoFile),
    imageAccept: imageFile?.accept.join(","),
    imageConfig,
    imageFile,
    videoAccept: videoFile?.accept.join(","),
    videoConfig,
    videoFile,
  };
};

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
    isValidInitialContent(initialSource) ? initialSource : DEFAULT_DOCUMENT,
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

  const extensions = useMemo(() => {
    const baseExtensions: AnyExtension[] = [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        link: {
          autolink: !readOnly,
          defaultProtocol: "https",
          HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
          isAllowedUri: (url) => normalizeSafeRichTextUrl(url) !== null,
          openOnClick: readOnly,
          protocols: ["http", "https", "mailto"],
          shouldAutoLink: (url) => normalizeSafeRichTextUrl(url) !== null,
        },
        // The external document sets the initial content, including its final block.
        trailingNode: false,
      }),
      TaskList,
      // oxlint-disable-next-line react/refs -- Tiptap reads this callback when its node view renders.
      TaskItem.configure({
        nested: true,
        HTMLAttributes: { "data-type": "taskItem" },
        a11y: { checkboxLabel: taskLabel },
      }),
      TableKit.configure({ table: { resizable: true, renderWrapper: true } }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      // oxlint-disable-next-line react/refs -- CharacterCount reads this callback when counting words.
      CharacterCount.configure({
        autoTrim: false,
        limit: null,
        textCounter: countGraphemes,
        wordCounter: countLocaleWords,
      }),
      // oxlint-disable-next-line react/refs -- The decoration plugin reads this callback after mount.
      Placeholder.configure({ placeholder: getPlaceholder }),
    ];

    /* oxlint-disable react/refs -- The URL predicates run when ProseMirror parses pasted HTML. */
    if (imageConfig.enabled) {
      baseExtensions.push(
        SafeImage.configure({
          canPasteUrl: (url) => canPasteMediaUrl("image", url),
          resize: {
            enabled: true,
            directions: ["bottom-left", "bottom-right"],
            alwaysPreserveAspectRatio: true,
            minWidth: 50,
            minHeight: 50,
          },
        }),
      );
    }
    if (videoConfig.enabled) {
      baseExtensions.push(
        Video.configure({ canPasteUrl: (url, embed) => canPasteMediaUrl("video", url, embed) }),
      );
    }
    /* oxlint-enable react/refs */

    return baseExtensions;
  }, [
    canPasteMediaUrl,
    countLocaleWords,
    getPlaceholder,
    imageConfig.enabled,
    readOnly,
    taskLabel,
    videoConfig.enabled,
  ]);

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

type EditorPartProps = ComponentPropsWithoutRef<"div">;

export const RichTextEditorContent = ({ className, ...props }: EditorPartProps) => (
  <Tiptap.Content
    className={cn("relative min-w-0", className)}
    data-slot="rich-text-editor-content"
    {...props}
  />
);

const getLimitState = (count: number, maxLength: number) => {
  if (count > maxLength) {
    return "over-limit" as const;
  }
  if (count === maxLength) {
    return "at-limit" as const;
  }
  if (count / maxLength >= 0.9) {
    return "near-limit" as const;
  }
  return "normal" as const;
};

const limitBarColorClass = (state: ReturnType<typeof getLimitState>): string => {
  if (state === "over-limit") {
    return "bg-destructive";
  }
  if (state === "at-limit" || state === "near-limit") {
    return "bg-chart-4";
  }
  return "bg-primary";
};

const LimitCounter = ({
  count,
  exceededMessage,
  label,
  locale,
  max,
}: {
  count: number;
  exceededMessage: string;
  label: string;
  locale: RichTextEditorLocale;
  max: number | null;
}) => {
  const limitState = max === null ? null : getLimitState(count, max);
  const isOverLimit = limitState === "over-limit";
  const progressWidth = max === null ? 0 : Math.min(100, (count / max) * 100);

  return (
    <>
      <span
        className={cn(
          "inline-flex items-center gap-2",
          isOverLimit && "font-medium text-destructive",
        )}
        data-limit-state={limitState ?? undefined}
        data-over-limit={isOverLimit || undefined}
      >
        <span>
          {label} · {count.toLocaleString(locale)}
          {max === null ? "" : ` / ${max.toLocaleString(locale)}`}
        </span>
        {limitState !== null && (
          <span
            aria-hidden
            className="inline-flex h-1.5 w-14 overflow-hidden rounded-full bg-muted"
          >
            <span
              className={cn(
                "h-full rounded-full transition-[width,background-color] duration-150 motion-reduce:transition-none",
                limitBarColorClass(limitState),
              )}
              style={{ width: `${progressWidth}%` }}
            />
          </span>
        )}
      </span>
      {isOverLimit && <output className="font-medium text-destructive">{exceededMessage}</output>}
    </>
  );
};

export const RichTextEditorStatusBar = ({ className, ...props }: EditorPartProps) => {
  const { clearMediaError, disabled, locale, maxLength, maxWords, mediaError, messages } =
    useEditorSettings();
  const { count, editable, words } = useTiptapState(({ editor }) => ({
    count: getDocumentCharacterCount(editor),
    editable: editor.isEditable,
    words: getDocumentWordCount(editor, locale),
  }));

  const isCharOverLimit = maxLength !== null && count > maxLength;
  const isWordOverLimit = maxWords !== null && words > maxWords;
  const isOverLimit = isCharOverLimit || isWordOverLimit;

  let modeLabel = messages.readOnly;
  if (disabled) {
    modeLabel = messages.disabled;
  } else if (editable) {
    modeLabel = messages.editable;
  }

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-4 py-2 text-xs text-muted-foreground",
        className,
      )}
      data-over-limit={isOverLimit || undefined}
      data-slot="rich-text-editor-status"
      {...props}
    >
      <LimitCounter
        count={count}
        exceededMessage={messages.limitExceeded}
        label={messages.characters}
        locale={locale}
        max={maxLength}
      />
      <LimitCounter
        count={words}
        exceededMessage={messages.wordLimitExceeded}
        label={messages.words}
        locale={locale}
        max={maxWords}
      />
      <span>{modeLabel}</span>
      {editable && mediaError && (
        <span className="inline-flex items-center gap-1 break-all text-destructive" role="alert">
          <span>
            {messages[mediaError.reason]} · {mediaError.file}
            {mediaError.extraCount > 0 ? ` (+${mediaError.extraCount})` : ""}
          </span>
          <button
            aria-label={messages.dismissError}
            className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-destructive/10"
            onClick={clearMediaError}
            type="button"
          >
            <HugeiconsIcon aria-hidden className="size-3" icon={Cancel01Icon} strokeWidth={2} />
          </button>
        </span>
      )}
    </div>
  );
};
