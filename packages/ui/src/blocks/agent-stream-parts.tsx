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
import { cn } from "cn";
import { type ReactNode, useEffect, useRef, useState } from "react";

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
  useMessageScroller,
} from "../components/message-scroller";
import { ScrollArea } from "../components/scroll-area";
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

function StreamAutoScroll({ streaming }: { streaming: boolean }) {
  const { scrollToEnd } = useMessageScroller();
  const wasStreaming = useRef(false);

  useEffect(() => {
    if (streaming && !wasStreaming.current) {
      scrollToEnd({ behavior: "auto" });
    }
    wasStreaming.current = streaming;
  }, [streaming, scrollToEnd]);

  return null;
}

export function AgentStream({
  children,
  status,
  error,
  streaming = false,
  emptyState,
  contentClassName,
  logClassName,
  locale,
}: {
  children: ReactNode;
  status?: string;
  error?: string;
  streaming?: boolean;
  emptyState?: ReactNode;
  contentClassName?: string;
  logClassName?: string;
} & Pick<UiLabelProps<"messageScroll">, "locale">) {
  return (
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      <StreamAutoScroll streaming={streaming} />
      <MessageScroller className={cn("min-h-0 flex-1", emptyState && "[container-type:size]")}>
        <ScrollArea
          className="min-h-0 flex-1"
          viewportRender={(props) => (
            <MessageScrollerViewport
              {...props}
              className={cn(
                props.className,
                "[scrollbar-width:none] [scrollbar-gutter:auto] [&::-webkit-scrollbar]:hidden",
              )}
              data-slot="message-scroller-viewport"
            />
          )}
        >
          <MessageScrollerContent
            role="presentation"
            className={cn(
              "gap-4 px-6 pt-5 pb-10",
              contentClassName,
              // An expanded composer can leave very little height even in a wide window.
              emptyState && "[@container(height<20rem)]:gap-0 [@container(height<20rem)]:py-2",
            )}
          >
            {emptyState}
            <div
              role="log"
              aria-live="polite"
              className={cn("flex min-w-0 flex-col gap-5", logClassName)}
            >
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
        </ScrollArea>
        <MessageScrollerButton direction="end" locale={locale} className="shadow-md" />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

export function AgentEmptyState({
  title,
  description,
  suggestions = [],
  suggestionsDisabled = false,
  onSelectSuggestion,
  variant = "card",
}: {
  title: string;
  description: string;
  suggestions?: readonly string[];
  suggestionsDisabled?: boolean;
  onSelectSuggestion?: (prompt: string) => void;
  variant?: "card" | "plain";
}) {
  const isPlain = variant === "plain";
  return (
    <Empty
      className={cn(
        "my-auto",
        isPlain
          ? "border-0 bg-transparent px-4 py-12"
          : "border border-dashed border-border/70 bg-muted/20 p-6",
        "[@container(height<20rem)]:py-2",
      )}
    >
      <EmptyHeader className={isPlain ? "max-w-md gap-3" : undefined}>
        <EmptyMedia
          className={cn(
            "[@container(height<14rem)]:hidden",
            isPlain && "size-12 rounded-2xl bg-primary/10 text-primary ring-1 ring-primary/15",
          )}
          variant="icon"
        >
          <HugeiconsIcon
            className={isPlain ? "size-5" : undefined}
            icon={AiSparklesIcon}
            strokeWidth={2}
            aria-hidden="true"
          />
        </EmptyMedia>
        <EmptyTitle
          className={isPlain ? "text-xl font-semibold tracking-tight text-foreground" : "text-base"}
        >
          {title}
        </EmptyTitle>
        <EmptyDescription className={isPlain ? "text-sm leading-relaxed" : undefined}>
          {description}
        </EmptyDescription>
      </EmptyHeader>
      {suggestions.length > 0 && onSelectSuggestion && (
        <EmptyContent className="max-w-full flex-row flex-wrap justify-center gap-2">
          {suggestions.map((prompt) => (
            <Button
              key={prompt}
              type="button"
              variant="outline"
              size="sm"
              disabled={suggestionsDisabled}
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
  variant = "compact",
  children,
}: {
  author: string;
  user: boolean;
  actions?: ReactNode;
  variant?: "compact" | "workspace";
  children: ReactNode;
}) {
  const isWorkspace = variant === "workspace";
  return (
    <Message
      align={user ? "end" : "start"}
      className={cn("items-start", isWorkspace ? "gap-3" : "gap-2.5")}
    >
      <MessageAvatar
        aria-hidden="true"
        className={
          user
            ? "mt-0.5 size-7 min-w-7 self-start bg-muted text-muted-foreground group-has-data-[slot=message-footer]/message:translate-y-0"
            : "mt-0.5 size-7 min-w-7 self-start bg-primary/10 text-primary ring-1 ring-primary/15 group-has-data-[slot=message-footer]/message:translate-y-0"
        }
      >
        <HugeiconsIcon
          icon={user ? UserIcon : AiSparklesIcon}
          strokeWidth={2}
          className="size-3.5"
        />
      </MessageAvatar>
      <MessageContent className={cn(isWorkspace ? "gap-1" : "gap-1.5")}>
        <MessageHeader className={user ? "justify-end px-1" : "px-0"}>
          <span>{author}</span>
        </MessageHeader>
        <Bubble
          variant={user ? "tinted" : "ghost"}
          align={user ? "end" : "start"}
          className={
            user
              ? isWorkspace
                ? "max-w-full rounded-2xl sm:max-w-[78%]"
                : "max-w-[88%]"
              : "w-full max-w-full"
          }
        >
          <BubbleContent
            className={cn(
              "grid min-w-0 grid-cols-1",
              isWorkspace ? "gap-2.5 text-[14.5px] leading-relaxed" : "gap-2",
            )}
          >
            {children}
          </BubbleContent>
        </Bubble>
        {actions && (
          <MessageFooter
            className={cn(
              "gap-0.5 text-muted-foreground transition-opacity [&_button]:size-7 [&_svg]:size-3.5",
              user
                ? "px-1 opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100 [@media(hover:none)]:opacity-100"
                : "flex-wrap px-0 opacity-60 group-focus-within/message:opacity-100 group-hover/message:opacity-100 hover:opacity-100 [@media(hover:none)]:opacity-100",
            )}
          >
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

const INLINE_TOKEN_RE =
  /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE_TOKEN_RE)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      nodes.push(text.slice(lastIndex, index));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={key++}
          className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] text-foreground"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={key++} className="font-semibold text-foreground">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(<em key={key++}>{token.slice(1, -1)}</em>);
    } else if (match[2] && match[3]) {
      nodes.push(
        <a
          key={key++}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-4 hover:text-primary"
        >
          {match[2]}
        </a>,
      );
    }
    lastIndex = index + token.length;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function renderMarkdownLines(segment: string, keyPrefix: string): ReactNode[] {
  const blocks: ReactNode[] = [];
  const lines = segment.split("\n");
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      blocks.push(
        <p key={`${keyPrefix}-h-${index}`} className="font-semibold text-foreground">
          {renderInlineMarkdown(heading[2]!)}
        </p>,
      );
      index += 1;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: ReactNode[] = [];
      const start = index;
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index] ?? "")) {
        const content = (lines[index] ?? "").replace(/^\s*[-*]\s+/, "");
        items.push(<li key={`${keyPrefix}-ul-${index}`}>{renderInlineMarkdown(content)}</li>);
        index += 1;
      }
      blocks.push(
        <ul key={`${keyPrefix}-ul-${start}`} className="list-disc space-y-1 pl-5">
          {items}
        </ul>,
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: ReactNode[] = [];
      const start = index;
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index] ?? "")) {
        const content = (lines[index] ?? "").replace(/^\s*\d+\.\s+/, "");
        items.push(<li key={`${keyPrefix}-ol-${index}`}>{renderInlineMarkdown(content)}</li>);
        index += 1;
      }
      blocks.push(
        <ol key={`${keyPrefix}-ol-${start}`} className="list-decimal space-y-1 pl-5">
          {items}
        </ol>,
      );
      continue;
    }

    const paragraphLines: string[] = [];
    const start = index;
    while (
      index < lines.length &&
      (lines[index] ?? "").trim() !== "" &&
      !/^(#{1,3})\s+/.test(lines[index] ?? "") &&
      !/^\s*(?:[-*]|\d+\.)\s+/.test(lines[index] ?? "")
    ) {
      paragraphLines.push(lines[index] ?? "");
      index += 1;
    }
    blocks.push(
      <p key={`${keyPrefix}-p-${start}`} className="leading-relaxed">
        {paragraphLines.map((paragraphLine, lineIdx) => (
          <span key={lineIdx}>
            {lineIdx > 0 && <br />}
            {renderInlineMarkdown(paragraphLine)}
          </span>
        ))}
      </p>,
    );
  }

  return blocks;
}

export function AgentStreamText({ text }: { text: string }) {
  if (!text) return null;
  const parts: ReactNode[] = [];
  const fenceRe = /```[^\n]*\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let segmentIndex = 0;

  for (const match of text.matchAll(fenceRe)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      parts.push(...renderMarkdownLines(text.slice(lastIndex, start), `s${segmentIndex++}`));
    }
    const code = (match[1] ?? "").replace(/\n$/, "");
    parts.push(
      <CodeBlock key={`code-${segmentIndex++}`} size="sm">
        <CodeBlockContent wrap>{code}</CodeBlockContent>
      </CodeBlock>,
    );
    lastIndex = start + match[0].length;
  }

  if (lastIndex < text.length) {
    parts.push(...renderMarkdownLines(text.slice(lastIndex), `s${segmentIndex++}`));
  }

  if (parts.length === 0) return null;

  return <div className="space-y-2 text-sm leading-relaxed [overflow-wrap:anywhere]">{parts}</div>;
}
