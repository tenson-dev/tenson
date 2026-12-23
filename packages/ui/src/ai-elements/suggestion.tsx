"use client";

import { AiSparklesIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";

import { Button } from "../components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/empty";

export function SuggestionEmptyState({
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
