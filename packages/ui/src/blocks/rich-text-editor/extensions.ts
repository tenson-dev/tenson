"use client";

import type { AnyExtension } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { TextAlign } from "@tiptap/extension-text-align";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { StarterKit } from "@tiptap/starter-kit";
import { useMemo } from "react";

import { countGraphemes } from "./limits";
import { type MediaKind, SafeImage, Video } from "./media";
import type { MediaDialogConfig } from "./settings";
import { isAllowedLink, LINK_PROTOCOLS } from "./url";

export function useEditorExtensions({
  canPasteMediaUrl,
  countLocaleWords,
  getPlaceholder,
  imageConfig,
  readOnly,
  taskLabel,
  videoConfig,
}: {
  canPasteMediaUrl: (kind: MediaKind, url: string, embed?: boolean) => boolean;
  countLocaleWords: (text: string) => number;
  getPlaceholder: () => string;
  imageConfig: MediaDialogConfig;
  readOnly: boolean;
  taskLabel: (node: ProseMirrorNode) => string;
  videoConfig: MediaDialogConfig;
}) {
  return useMemo(() => {
    const baseExtensions: AnyExtension[] = [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        link: {
          autolink: !readOnly,
          defaultProtocol: "https",
          HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
          isAllowedUri: isAllowedLink,
          openOnClick: readOnly,
          protocols: LINK_PROTOCOLS,
          shouldAutoLink: isAllowedLink,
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
}
