import { type ReactNode, useEffect, useRef } from "react";

import { SheetBody } from "../components/sheet";
import { cn } from "../lib/utils";

export function AgentStream({
  children,
  status,
  error,
}: {
  children: ReactNode;
  status?: string;
  error?: string;
}) {
  const view = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const element = view.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  });
  return (
    <SheetBody
      ref={view}
      onScroll={({ currentTarget: el }) => {
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}
    >
      <div role="log" aria-live="polite" className="grid gap-5">
        {children}
      </div>
      {status && <output className="mt-3 block text-muted-foreground">{status}</output>}
      {error && (
        <p role="alert" className="mt-3 text-destructive">
          {error}
        </p>
      )}
    </SheetBody>
  );
}

export function AgentMessage({
  author,
  user,
  children,
}: {
  author: string;
  user: boolean;
  children: ReactNode;
}) {
  return (
    <article
      className={cn(
        "grid min-w-0 gap-1",
        user && "max-w-[90%] justify-self-end rounded-xl bg-muted px-4 py-3",
      )}
    >
      <h3 className="text-xs font-medium text-muted-foreground">{author}</h3>
      {children}
    </article>
  );
}

export function AgentStreamText({ text }: { text: string }) {
  return (
    <span className="leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">{text}</span>
  );
}
