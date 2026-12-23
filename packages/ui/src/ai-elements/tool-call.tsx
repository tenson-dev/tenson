"use client";

import { AlertCircleIcon, Wrench01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode } from "react";

import { CodeBlock, CodeBlockContent } from "../components/code-block";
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

export function ToolCallTrace({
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
