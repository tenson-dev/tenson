"use client";

import { AiSparklesIcon, AlertCircleIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import { type ReactNode, useEffect, useRef } from "react";

import { Alert, AlertDescription } from "../components/alert";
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../components/sheet";
import { TraceIcon, TraceLine, TraceTitle } from "../components/trace";
import { type UiLabelProps } from "../lib/labels";

export function ChatDrawer({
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
      {/* 会话内容异步加载，初始焦点固定在抽屉本身，避免随首个可交互控件变化。 */}
      <SheetContent
        initialFocus="content"
        className="outline-none data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
      >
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

export function ChatStream({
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
