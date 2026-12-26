"use client";

import type { Editor, JSONContent } from "@tiptap/core";
import { Plugin, type PluginKey } from "@tiptap/pm/state";
import { useMemo } from "react";

import {
  type MediaKind,
  type RichTextEditorImageOptions,
  type RichTextEditorMediaFileOptions,
  type RichTextEditorVideoOptions,
  isSafeMediaSrc,
  normalizeImageConfig,
  normalizeVideoConfig,
} from "./media";
import type { MediaError, MediaDialogConfig } from "./settings";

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

export const collectMediaBatch = (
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

export const createMediaFilePlugin = (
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

export const useMediaConfigs = (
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
