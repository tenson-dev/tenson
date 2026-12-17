"use client";

import {
  AiBrain01Icon,
  AiSparklesIcon,
  AlertCircleIcon,
  Copy01Icon,
  Tick02Icon,
  UserIcon,
  Wrench01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useEffect, useState } from "react";

import { Alert, AlertDescription } from "../components/alert";
import { Bubble, BubbleContent } from "../components/bubble";
import { Button } from "../components/button";
import { CodeBlock, CodeBlockContent } from "../components/code-block";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/empty";
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
  MessageHeader,
} from "../components/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "../components/message-scroller";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "../components/trace";
import { type UiLabelProps, useUiLabels } from "../lib/labels";

export function AgentStream({
  children,
  status,
  error,
  streaming = false,
  emptyState,
  locale,
}: {
  children: ReactNode;
  status?: string;
  error?: string;
  streaming?: boolean;
  emptyState?: ReactNode;
} & Pick<UiLabelProps<"messageScroll">, "locale">) {
  return (
    <MessageScrollerProvider autoScroll={streaming} defaultScrollPosition="end">
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport>
          <MessageScrollerContent role="presentation" className="gap-4 p-6">
            {emptyState}
            <div role="log" aria-live="polite" className="flex min-w-0 flex-col gap-5">
              {children}
            </div>
            {status && (
              <output className="block">
                <TraceLine status="running" className="text-xs">
                  <TraceIcon>
                    <HugeiconsIcon icon={AiSparklesIcon} strokeWidth={2} />
                  </TraceIcon>
                  <TraceTitle>{status}</TraceTitle>
                </TraceLine>
              </output>
            )}
            {error && (
              <Alert variant="destructive" role="alert">
                <HugeiconsIcon icon={AlertCircleIcon} strokeWidth={2} aria-hidden="true" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton direction="end" locale={locale} className="shadow-md" />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

export function AgentEmptyState({
  title,
  description,
  suggestions = [],
  onSelectSuggestion,
}: {
  title: string;
  description: string;
  suggestions?: readonly string[];
  onSelectSuggestion?: (prompt: string) => void;
}) {
  return (
    <Empty className="my-auto border border-dashed border-border/70 bg-muted/20 p-6">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <HugeiconsIcon icon={AiSparklesIcon} strokeWidth={2} aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle className="text-base">{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {suggestions.length > 0 && onSelectSuggestion && (
        <EmptyContent className="max-w-full flex-row flex-wrap justify-center gap-2">
          {suggestions.map((prompt) => (
            <Button
              key={prompt}
              type="button"
              variant="outline"
              size="sm"
              className="h-auto max-w-full rounded-full px-3 py-1.5 text-left text-xs font-normal whitespace-normal"
              onClick={() => onSelectSuggestion(prompt)}
            >
              {prompt}
            </Button>
          ))}
        </EmptyContent>
      )}
    </Empty>
  );
}

export function AgentMessage({
  author,
  user,
  actions,
  children,
}: {
  author: string;
  user: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Message align={user ? "end" : "start"} className="items-start gap-2.5">
      <MessageAvatar
        aria-hidden="true"
        className={
          user
            ? "mt-0.5 size-7 min-w-7 self-start bg-muted text-muted-foreground"
            : "mt-0.5 size-7 min-w-7 self-start bg-primary/10 text-primary ring-1 ring-primary/15"
        }
      >
        <HugeiconsIcon
          icon={user ? UserIcon : AiSparklesIcon}
          strokeWidth={2}
          className="size-3.5"
        />
      </MessageAvatar>
      <MessageContent className="gap-1.5">
        <MessageHeader className={user ? "justify-end px-1" : "px-0"}>
          <span>{author}</span>
        </MessageHeader>
        <Bubble
          variant={user ? "tinted" : "ghost"}
          align={user ? "end" : "start"}
          className={user ? "max-w-[88%]" : "w-full max-w-full"}
        >
          <BubbleContent className="grid min-w-0 gap-2">{children}</BubbleContent>
        </Bubble>
        {actions && (
          <MessageFooter className={user ? "px-1 pt-0.5" : "flex-wrap gap-2 px-0 pt-0.5"}>
            {actions}
          </MessageFooter>
        )}
      </MessageContent>
    </Message>
  );
}

export function AgentCopyButton({
  text,
  locale,
  labels,
}: {
  text: string;
} & UiLabelProps<"codeBlock">) {
  const copyLabels = useUiLabels("codeBlock", { locale, labels });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={copied ? copyLabels.copied : copyLabels.copy}
        title={copied ? copyLabels.copied : copyLabels.copy}
        onClick={() => {
          navigator.clipboard
            ?.writeText(text)
            .then(() => setCopied(true))
            .catch(() => {});
        }}
      >
        <HugeiconsIcon aria-hidden="true" icon={copied ? Tick02Icon : Copy01Icon} strokeWidth={2} />
      </Button>
      <span aria-live="polite" className="sr-only">
        {copied ? copyLabels.copied : ""}
      </span>
    </>
  );
}

export function AgentReasoning({
  text,
  streaming = false,
  label,
  locale,
}: {
  text: string;
  streaming?: boolean;
  label?: string;
} & Pick<UiLabelProps<"agent">, "locale">) {
  const defaults = useUiLabels("agent", { locale });
  if (!text.trim()) return null;
  return (
    <Trace className="gap-1.5">
      <TraceCollapsible defaultOpen={streaming}>
        <TraceCollapsibleTrigger>
          <TraceLine status={streaming ? "running" : undefined} className="text-xs">
            <TraceIcon>
              <HugeiconsIcon icon={AiBrain01Icon} strokeWidth={2} />
            </TraceIcon>
            <TraceTitle>{label ?? (streaming ? defaults.thinking : defaults.thought)}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">
          {text}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

export function AgentToolTrace({
  title,
  status,
  description,
  details,
  children,
}: {
  title: string;
  status?: "running" | "error";
  description?: string;
  details?: string;
  children?: ReactNode;
}) {
  return (
    <Trace className="gap-2">
      {details ? (
        <TraceCollapsible>
          <TraceCollapsibleTrigger>
            <TraceLine status={status} className="text-xs">
              <TraceIcon>
                <HugeiconsIcon
                  icon={status === "error" ? AlertCircleIcon : Wrench01Icon}
                  strokeWidth={2}
                />
              </TraceIcon>
              <TraceTitle>{title}</TraceTitle>
              {description && <TraceDescription>{description}</TraceDescription>}
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <CodeBlock size="sm" variant={status === "error" ? "destructive" : "default"}>
              <CodeBlockContent wrap>{details}</CodeBlockContent>
            </CodeBlock>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        <TraceLine status={status} className="text-xs">
          <TraceIcon>
            <HugeiconsIcon
              icon={status === "error" ? AlertCircleIcon : Wrench01Icon}
              strokeWidth={2}
            />
          </TraceIcon>
          <TraceTitle>{title}</TraceTitle>
          {description && <TraceDescription>{description}</TraceDescription>}
        </TraceLine>
      )}
      {children}
    </Trace>
  );
}

export function AgentStreamText({ text }: { text: string }) {
  return (
    <span className="text-sm leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
      {text}
    </span>
  );
}
