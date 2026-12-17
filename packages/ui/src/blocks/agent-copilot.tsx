"use client";

import { AiSparklesIcon, ArrowUp02Icon, StopIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useId, useState } from "react";

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from "../components/input-group";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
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
  locale,
  onSend,
  onStop,
}: {
  labels: { message: string; send: string; stop: string; placeholder?: string; hint?: string };
  loading: boolean;
  streaming: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
} & Pick<UiLabelProps<"agent">, "locale">) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const defaults = useUiLabels("agent", { locale });
  const canSend = Boolean(draft.trim()) && !loading && !streaming;

  function submitDraft() {
    if (!canSend) return;
    onSend(draft.trim());
    setDraft("");
  }

  return (
    <SheetFooter className="border-t bg-background/80 px-6 py-4 backdrop-blur-xs">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submitDraft();
        }}
      >
        <label htmlFor={id} className="sr-only">
          {labels.message}
        </label>
        <InputGroup className="h-auto rounded-xl border-border/80 bg-muted/40 shadow-xs transition-colors focus-within:border-ring focus-within:bg-background">
          <InputGroupTextarea
            id={id}
            required
            rows={2}
            placeholder={labels.placeholder}
            className="max-h-40 min-h-12 px-3.5 pt-3 pb-1 text-sm"
            value={draft}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submitDraft();
              }
            }}
          />
          <InputGroupAddon
            align="block-end"
            className="justify-between border-t border-border/40 px-2.5 py-2"
          >
            <InputGroupText className="text-xs text-muted-foreground/80">
              {labels.hint ?? defaults.composerHint}
            </InputGroupText>
            {streaming ? (
              <InputGroupButton
                type="button"
                variant="secondary"
                size="icon-sm"
                className="rounded-lg"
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
                className="rounded-lg"
                aria-label={labels.send}
                title={labels.send}
                disabled={loading || !draft.trim()}
              >
                <HugeiconsIcon icon={ArrowUp02Icon} strokeWidth={2} aria-hidden="true" />
              </InputGroupButton>
            )}
          </InputGroupAddon>
        </InputGroup>
      </form>
    </SheetFooter>
  );
}
