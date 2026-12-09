"use client";

import { ImageAdd01Icon, Upload01Icon, Video01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { SelectionBookmark, Transaction } from "@tiptap/pm/state";
import { useTiptapState } from "@tiptap/react";
import { ToolbarButton } from "@ui-sdk/react/toolbar";
import { cn } from "cn";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Button, buttonVariants } from "../../components/button";
import { Input } from "../../components/input";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/tooltip";
import type { MediaKind, VideoEmbedProvider } from "./media";
import {
  isSafeExternalMediaUrl,
  isSafeMediaSrc,
  normalizeMediaUrl,
  resolveVideoEmbed,
} from "./media";
import type { EditorMessage } from "./messages";
import { editorMessages } from "./messages";
import type { MediaDialogConfig } from "./root";
import { useEditorSettings, useRichTextEditor } from "./root";

const iconButtonClass = buttonVariants({ size: "icon-sm", variant: "ghost" });
const activeButtonClass =
  "bg-primary text-primary-foreground not-data-disabled:not-disabled:hover:bg-primary/80 data-open:not-data-disabled:not-disabled:bg-primary/80";

const PROVIDER_LABELS: Record<VideoEmbedProvider, string> = {
  bilibili: "Bilibili",
  vimeo: "Vimeo",
  youtube: "YouTube",
};

type MediaValidationResult =
  | { attrs: Record<string, string | null>; ok: true }
  | { error: EditorMessage; ok: false };

const validateMediaSubmission = ({
  config,
  isEditing,
  kind,
  originalSrc,
  rawSecondary,
  rawUrl,
}: {
  config: MediaDialogConfig;
  isEditing: boolean;
  kind: MediaKind;
  originalSrc: string;
  rawSecondary: string;
  rawUrl: string;
}): MediaValidationResult => {
  const invalidUrlKey: EditorMessage = kind === "image" ? "invalidImageUrl" : "invalidVideoUrl";
  const trimmedUrl = rawUrl.trim();
  const keptExistingSrc =
    isEditing &&
    trimmedUrl.length > 0 &&
    trimmedUrl === originalSrc &&
    isSafeMediaSrc(originalSrc, kind);

  const normalizedUrl = keptExistingSrc ? originalSrc : normalizeMediaUrl(trimmedUrl);

  if (!normalizedUrl) {
    return { error: invalidUrlKey, ok: false };
  }
  if (
    !keptExistingSrc &&
    (!isSafeExternalMediaUrl(normalizedUrl) ||
      (config.validateUrl && !config.validateUrl(normalizedUrl)))
  ) {
    return { error: invalidUrlKey, ok: false };
  }

  if (kind === "image") {
    const alt = rawSecondary.trim();
    return {
      attrs: { alt: alt || null, src: normalizedUrl },
      ok: true,
    };
  }

  const embed = resolveVideoEmbed(normalizedUrl);
  if (embed) {
    if (!config.allowEmbed) {
      return { error: "embedNotAllowed", ok: false };
    }
    return {
      attrs: { poster: null, src: embed.embedUrl },
      ok: true,
    };
  }

  const trimmedPoster = rawSecondary.trim();
  if (!trimmedPoster) {
    return {
      attrs: { poster: null, src: normalizedUrl },
      ok: true,
    };
  }
  const poster = normalizeMediaUrl(trimmedPoster);
  if (!poster || !isSafeExternalMediaUrl(poster)) {
    return { error: "invalidPosterUrl", ok: false };
  }
  return {
    attrs: { poster, src: normalizedUrl },
    ok: true,
  };
};

const LocalOnlyMediaButton = ({ kind }: { kind: MediaKind }) => {
  const { locale, openFilePicker } = useEditorSettings();
  const messages = editorMessages[locale];
  const label = kind === "image" ? messages.image : messages.video;
  const Icon = kind === "image" ? ImageAdd01Icon : Video01Icon;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ToolbarButton
            aria-label={label}
            className={iconButtonClass}
            onClick={() => openFilePicker(kind)}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          />
        }
      >
        <HugeiconsIcon aria-hidden className="size-4" icon={Icon} strokeWidth={2} />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
};

const UrlMediaPopoverButton = ({
  config,
  kind,
}: {
  config: MediaDialogConfig;
  kind: MediaKind;
}) => {
  const { locale, openFilePicker, registerMediaOpener } = useEditorSettings();
  const messages = editorMessages[locale];
  const { editor } = useRichTextEditor();
  const active = useTiptapState(({ editor: instance }) => instance.isActive(kind));
  const [open, setOpen] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [originalSrc, setOriginalSrc] = useState("");
  const [url, setUrl] = useState("");
  const [secondary, setSecondary] = useState("");
  const [errorKey, setErrorKey] = useState<EditorMessage | null>(null);
  const selection = useRef<SelectionBookmark | null>(null);
  const urlId = useId();
  const secondaryId = useId();

  const openPopover = useCallback(() => {
    if (!editor.isEditable) {
      return;
    }
    selection.current = editor.state.selection.getBookmark();
    const editingExisting = editor.isActive(kind);
    const attrs = editingExisting ? editor.getAttributes(kind) : {};
    const currentSrc = typeof attrs.src === "string" ? attrs.src : "";
    const secondaryAttr = kind === "image" ? attrs.alt : attrs.poster;
    const currentSecondary = typeof secondaryAttr === "string" ? secondaryAttr : "";

    setIsEditing(editingExisting);
    setOriginalSrc(currentSrc);
    setUrl(currentSrc);
    setSecondary(currentSecondary);
    setErrorKey(null);
    setOpen(true);
  }, [editor, kind]);

  useEffect(() => registerMediaOpener(kind, openPopover), [kind, openPopover, registerMediaOpener]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const mapSelection = ({ transaction }: { transaction: Transaction }) => {
      selection.current = selection.current?.map(transaction.mapping) ?? null;
    };
    editor.on("transaction", mapSelection);
    return () => {
      editor.off("transaction", mapSelection);
    };
  }, [editor, open]);

  const detectedEmbed = kind === "video" && config.allowEmbed ? resolveVideoEmbed(url) : null;

  const submitMedia = () => {
    const result = validateMediaSubmission({
      config,
      isEditing,
      kind,
      originalSrc,
      rawSecondary: secondary,
      rawUrl: url,
    });
    if (!result.ok) {
      setErrorKey(result.error);
      return;
    }

    const applied = isEditing
      ? editor
          .chain()
          .command(({ tr }) => {
            if (selection.current) {
              tr.setSelection(selection.current.resolve(tr.doc));
            }
            return true;
          })
          .updateAttributes(kind, result.attrs)
          .focus()
          .run()
      : editor
          .chain()
          .command(({ tr }) => {
            if (selection.current) {
              tr.setSelection(selection.current.resolve(tr.doc));
            }
            return true;
          })
          .command(({ chain, state }) =>
            chain()
              .insertContentAt(state.selection.to, {
                attrs: result.attrs,
                type: kind,
              })
              .run(),
          )
          .focus()
          .run();

    if (!applied) {
      setErrorKey(kind === "image" ? "invalidImageUrl" : "invalidVideoUrl");
      return;
    }
    setOpen(false);
  };

  const handleFieldKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      submitMedia();
    }
  };

  const Icon = kind === "image" ? ImageAdd01Icon : Video01Icon;
  const triggerLabel = kind === "image" ? messages.image : messages.video;
  const addressLabel = kind === "image" ? messages.imageAddress : messages.videoAddress;
  const secondaryLabel = kind === "image" ? messages.imageAlt : messages.videoPoster;
  const addressPlaceholder =
    kind === "image" ? "https://example.com/image.png" : "https://example.com/video.mp4";

  let submitLabel = messages.insertVideo;
  if (kind === "image") {
    submitLabel = isEditing ? messages.updateImage : messages.insertImage;
  } else if (isEditing) {
    submitLabel = messages.updateVideo;
  }

  return (
    <Popover
      onOpenChange={(next) => {
        if (next) {
          openPopover();
          return;
        }
        setOpen(false);
      }}
      open={open}
    >
      <Tooltip disabled={open}>
        <TooltipTrigger
          render={
            <ToolbarButton
              aria-label={triggerLabel}
              aria-pressed={active}
              className={cn(iconButtonClass, active && activeButtonClass)}
              onMouseDown={(event) => event.preventDefault()}
              render={<PopoverTrigger />}
            />
          }
        >
          <HugeiconsIcon aria-hidden className="size-4" icon={Icon} strokeWidth={2} />
        </TooltipTrigger>
        <TooltipContent>{triggerLabel}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        aria-label={triggerLabel}
        className="grid max-w-[calc(100dvw-2rem)] gap-3"
        initialFocus="input"
      >
        <div className="flex items-center justify-between gap-2">
          <label className="text-sm font-medium" htmlFor={urlId}>
            {addressLabel}
          </label>
          {detectedEmbed && (
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
              {PROVIDER_LABELS[detectedEmbed.provider]}
            </span>
          )}
        </div>
        <Input
          aria-invalid={errorKey !== null || undefined}
          id={urlId}
          inputMode="url"
          onChange={(event) => {
            setUrl(event.target.value);
            setErrorKey(null);
          }}
          onKeyDown={handleFieldKeyDown}
          placeholder={addressPlaceholder}
          value={url}
        />
        {!detectedEmbed && (
          <>
            <label className="text-sm font-medium" htmlFor={secondaryId}>
              {secondaryLabel}
            </label>
            <Input
              id={secondaryId}
              inputMode={kind === "video" ? "url" : undefined}
              onChange={(event) => {
                setSecondary(event.target.value);
                setErrorKey(null);
              }}
              onKeyDown={handleFieldKeyDown}
              placeholder={kind === "video" ? "https://example.com/poster.jpg" : secondaryLabel}
              value={secondary}
            />
          </>
        )}
        {errorKey && (
          <p className="text-xs text-destructive" role="alert">
            {messages[errorKey]}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          {config.hasFile && (
            <Button
              className="mr-auto"
              onClick={() => {
                setOpen(false);
                openFilePicker(kind);
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              <HugeiconsIcon aria-hidden className="size-3.5" icon={Upload01Icon} strokeWidth={2} />
              {messages.uploadLocalFile}
            </Button>
          )}
          <Button onClick={submitMedia} size="sm" type="button">
            {submitLabel}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
};

export const EditorMediaButton = ({ kind }: { kind: MediaKind }) => {
  const { imageConfig, videoConfig } = useEditorSettings();
  const config = kind === "image" ? imageConfig : videoConfig;
  if (!config.enabled) {
    return null;
  }
  if (!config.allowUrl) {
    return <LocalOnlyMediaButton kind={kind} />;
  }
  return <UrlMediaPopoverButton config={config} kind={kind} />;
};
