"use client";

import { AiBrain01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "../components/trace";
import { type UiLabelProps, useUiLabels } from "../lib/labels";

export function Reasoning({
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
