"use client";

import { AiSparklesIcon, ArrowUp02Icon, StopIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
  type TextareaHTMLAttributes,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "../components/input-group";
import { ScrollArea } from "../components/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../components/sheet";
import { type UiLabelProps, useUiLabels } from "../lib/labels";

export function AgentCopilot({
  title,
  description,
  actions,
  children,
  onClose,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader className="gap-3 px-6 py-4 pr-14">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/15"
            >
              <HugeiconsIcon icon={AiSparklesIcon} strokeWidth={2} className="size-4.5" />
            </span>
            <div className="grid min-w-0 gap-1">
              <SheetTitle>{title}</SheetTitle>
              <SheetDescription>{description}</SheetDescription>
            </div>
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </SheetHeader>
        {children}
      </SheetContent>
    </Sheet>
  );
}

export function AgentComposer({
  labels,
  loading,
  streaming,
  layout = "drawer",
  contentClassName,
  attachments,
  actions,
  overlay,
  value,
  onValueChange,
  textareaRef,
  onTextareaKeyDown,
  onTextareaSelect,
  textareaAriaProps,
  submitDisabled,
  onFiles,
  locale,
  onSend,
  onStop,
}: {
  labels: { message: string; send: string; stop: string; placeholder?: string; hint?: string };
  loading: boolean;
  streaming: boolean;
  layout?: "drawer" | "workspace";
  contentClassName?: string;
  attachments?: ReactNode;
  actions?: ReactNode;
  overlay?: ReactNode;
  value?: string;
  onValueChange?: (value: string) => void;
  textareaRef?: Ref<HTMLTextAreaElement>;
  onTextareaKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onTextareaSelect?: (event: SyntheticEvent<HTMLTextAreaElement>) => void;
  textareaAriaProps?: Pick<
    TextareaHTMLAttributes<HTMLTextAreaElement>,
    "aria-activedescendant" | "aria-autocomplete" | "aria-controls" | "aria-expanded" | "role"
  >;
  submitDisabled?: boolean;
  onFiles?: (files: File[]) => void;
  onSend: (text: string) => void | Promise<boolean>;
  onStop: () => void;
} & Pick<UiLabelProps<"agent">, "locale">) {
  const id = useId();
  const [uncontrolledDraft, setUncontrolledDraft] = useState("");
  const controlled = value !== undefined;
  const draft = controlled ? value : uncontrolledDraft;
  const latestDraftRef = useRef(draft);
  useEffect(() => {
    latestDraftRef.current = draft;
  }, [draft]);
  const defaults = useUiLabels("agent", { locale });
  const isWorkspace = layout === "workspace";
  const [dropping, setDropping] = useState(false);
  const canSend = Boolean(draft.trim()) && !loading && !streaming && !submitDisabled;

  function updateDraft(next: string) {
    latestDraftRef.current = next;
    if (!controlled) setUncontrolledDraft(next);
    onValueChange?.(next);
  }

  function submitDraft() {
    if (!canSend) return;
    const submittedDraft = draft;
    const submitted = onSend(submittedDraft.trim());
    if (!submitted) {
      updateDraft("");
      return;
    }
    // A rejected submission must preserve the question. A late acceptance must not erase new edits.
    void submitted.then((accepted) => {
      if (!accepted) return;
      if (controlled) {
        if (latestDraftRef.current === submittedDraft) {
          latestDraftRef.current = "";
          onValueChange?.("");
        }
      } else {
        setUncontrolledDraft((current) => (current === submittedDraft ? "" : current));
      }
    });
  }

  return (
    <div
      className={cn(
        "shrink-0",
        isWorkspace
          ? "bg-linear-to-t from-card via-card/95 to-transparent px-4 pt-2 pb-5 sm:px-6"
          : "border-t bg-background/80 px-6 py-4 backdrop-blur-xs",
      )}
    >
      <form
        className={cn("relative", contentClassName)}
        onSubmit={(event) => {
          event.preventDefault();
          submitDraft();
        }}
      >
        {overlay}
        <label htmlFor={id} className="sr-only">
          {labels.message}
        </label>
        <InputGroup
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = onFiles ? "copy" : "none";
            setDropping(Boolean(onFiles));
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              setDropping(false);
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            setDropping(false);
            onFiles?.(Array.from(event.dataTransfer.files));
          }}
          className={cn(
            "h-auto transition-[border-color,background-color,box-shadow]",
            dropping && "ring-2 ring-primary",
            isWorkspace
              ? "rounded-2xl border-border/80 bg-muted/30 shadow-xs focus-within:border-primary/40 focus-within:bg-background focus-within:shadow-sm focus-within:ring-3 focus-within:ring-ring/15"
              : "rounded-xl border-border/80 bg-muted/40 shadow-xs focus-within:border-ring focus-within:bg-background",
          )}
        >
          {attachments}
          <ScrollArea className={cn("mt-1.5 w-full", isWorkspace ? "max-h-48" : "max-h-40")}>
            <InputGroupTextarea
              ref={textareaRef}
              id={id}
              required
              rows={isWorkspace ? 1 : 2}
              placeholder={labels.placeholder}
              className={cn(
                "field-sizing-content resize-none overflow-hidden text-sm",
                isWorkspace ? "min-h-10 px-4 pt-2 pb-1.5" : "min-h-10 px-3.5 pt-2 pb-1",
              )}
              {...textareaAriaProps}
              value={draft}
              onChange={(event) => updateDraft(event.currentTarget.value)}
              onSelect={onTextareaSelect}
              onPaste={(event) => {
                if (!onFiles) return;
                const images = Array.from(event.clipboardData.files).filter((file) =>
                  file.type.startsWith("image/"),
                );
                if (!images.length) return;
                // Screenshots can also have a text representation. A single
                // paste adds only the image and leaves the question intact.
                event.preventDefault();
                onFiles(images);
              }}
              onKeyDown={(event) => {
                onTextareaKeyDown?.(event);
                if (event.defaultPrevented) return;
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  submitDraft();
                }
              }}
            />
          </ScrollArea>
          <InputGroupAddon
            align="block-end"
            className={cn(
              "justify-between",
              isWorkspace ? "px-3 pt-1 pb-2.5" : "border-t border-border/40 px-2.5 py-2",
            )}
          >
            {actions}
            <InputGroupText className="min-w-0 flex-1 text-xs text-muted-foreground/75">
              {labels.hint ?? defaults.composerHint}
            </InputGroupText>
            {streaming ? (
              <InputGroupButton
                type="button"
                variant="secondary"
                size="icon-sm"
                className={isWorkspace ? "rounded-full" : "rounded-lg"}
                aria-label={labels.stop}
                title={labels.stop}
                onClick={onStop}
              >
                <HugeiconsIcon icon={StopIcon} strokeWidth={2} aria-hidden="true" />
              </InputGroupButton>
            ) : (
              <InputGroupButton
                type="submit"
                variant="default"
                size="icon-sm"
                className={isWorkspace ? "rounded-full" : "rounded-lg"}
                aria-label={labels.send}
                title={labels.send}
                disabled={!canSend}
              >
                <HugeiconsIcon icon={ArrowUp02Icon} strokeWidth={2} aria-hidden="true" />
              </InputGroupButton>
            )}
          </InputGroupAddon>
        </InputGroup>
      </form>
    </div>
  );
}
