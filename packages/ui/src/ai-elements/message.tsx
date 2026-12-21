"use client";

import { AiSparklesIcon, Copy01Icon, Tick02Icon, UserIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import { type ReactNode, useEffect, useState } from "react";

import { Bubble, BubbleContent } from "../components/bubble";
import { Button } from "../components/button";
import { CodeBlock, CodeBlockContent } from "../components/code-block";
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
  MessageHeader,
} from "../components/message";
import { type UiLabelProps, useUiLabels } from "../lib/labels";

export function ChatMessage({
  author,
  user,
  actions,
  variant = "compact",
  continued = false,
  children,
}: {
  author: string;
  user: boolean;
  actions?: ReactNode;
  variant?: "compact" | "workspace";
  continued?: boolean;
  children: ReactNode;
}) {
  const isWorkspace = variant === "workspace";
  const hideChrome = !user && continued;
  return (
    <Message
      align={user ? "end" : "start"}
      className={cn(
        "items-start",
        isWorkspace ? "gap-3" : "gap-2.5",
        hideChrome && (isWorkspace ? "-mt-3.5" : "-mt-3"),
      )}
    >
      {hideChrome ? (
        <span aria-hidden="true" className="w-7 shrink-0" />
      ) : (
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
      )}
      <MessageContent className={cn(isWorkspace ? "gap-1" : "gap-1.5")}>
        {hideChrome ? null : (
          <MessageHeader className={user ? "justify-end px-1" : "px-0"}>
            <span>{author}</span>
          </MessageHeader>
        )}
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

export function MessageCopyButton({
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

export function MessageText({ text }: { text: string }) {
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
