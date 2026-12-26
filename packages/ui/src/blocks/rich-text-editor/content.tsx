"use client";

import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Tiptap, useTiptapState } from "@tiptap/react";
import { cn } from "cn";
import type { ComponentPropsWithoutRef } from "react";

import { getDocumentCharacterCount, getDocumentWordCount } from "./limits";
import type { RichTextEditorLocale } from "./messages";
import { useEditorSettings } from "./settings";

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
