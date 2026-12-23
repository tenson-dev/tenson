import { ArrowDown01Icon, BookOpen02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { UIMessage } from "@tenson/agent/client";
import {
  attachmentLocationSchema,
  knowledgeSourcesSchema,
  messageAttachmentSchema,
} from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import { cn } from "@tenson/ui/lib/utils";
import { createContext, useId, useState } from "react";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../lib/format";
import { KnowledgeLocation } from "./knowledge-location";

export type KnowledgeSource = ReturnType<typeof knowledgeSourcesSchema.parse>["sources"][number];

const MIN_APPLIED_RERANK_SCORE = 0.05;

function sourceScore(source: KnowledgeSource) {
  return source.rerankStatus === "applied" && source.rerankScore !== null
    ? source.rerankScore
    : source.hybridScore;
}

export function normalizeKnowledgeSources(sources: readonly KnowledgeSource[]): KnowledgeSource[] {
  const byChunk = new Map<string, KnowledgeSource>();
  for (const source of sources) {
    if (
      source.rerankStatus === "applied" &&
      source.rerankScore !== null &&
      source.rerankScore < MIN_APPLIED_RERANK_SCORE
    ) {
      continue;
    }
    const key = `${source.documentId}:${source.ordinal}`;
    const existing = byChunk.get(key);
    if (!existing || sourceScore(source) > sourceScore(existing)) {
      byChunk.set(key, source);
    }
  }
  return [...byChunk.values()].sort((a, b) => sourceScore(b) - sourceScore(a));
}

export interface MessageKnowledgeSources {
  anchorToolCallId: string;
  sources: KnowledgeSource[];
}

export const MessageKnowledgeSourcesContext = createContext<MessageKnowledgeSources | null>(null);

export function aggregateMessageKnowledgeSources(
  parts: UIMessage["parts"],
): MessageKnowledgeSources | null {
  let anchorToolCallId: string | undefined;
  const collected: KnowledgeSource[] = [];
  for (const part of parts) {
    if (part.type !== "tool-call" || part.name !== "searchKnowledgeBase") continue;
    const parsed = knowledgeSourcesSchema.safeParse(part.resultMetadata).data?.sources;
    if (!parsed) continue;
    anchorToolCallId = part.id;
    collected.push(...parsed);
  }
  if (!anchorToolCallId) return null;
  return { anchorToolCallId, sources: normalizeKnowledgeSources(collected) };
}

type Sources = { canRead: boolean; filesByMessage: ReadonlyMap<string, unknown> };
export const DocumentSources = createContext<Sources>({
  canRead: false,
  filesByMessage: new Map(),
});

export function resolveDocumentLocation(metadata: unknown, { canRead, filesByMessage }: Sources) {
  if (!canRead) return;
  const location = attachmentLocationSchema.safeParse(metadata).data;
  if (!location) return;
  const { messageId, fileIndex } = location;
  const files = messageId && filesByMessage.get(messageId);
  // Resolve names only from this page's authorized User messages. Tool
  // coordinates outlive a download permission, and may precede this page.
  const file =
    fileIndex && Array.isArray(files)
      ? messageAttachmentSchema.safeParse(files[fileIndex - 1]).data
      : undefined;
  if (fileIndex && files && !file) return;
  return { location, file };
}

export function DocumentLocation({
  source,
}: {
  source: NonNullable<ReturnType<typeof resolveDocumentLocation>>;
}) {
  const t = useTranslations("shell.copilot.documentSource");
  const { formatNumber } = useAdminFormat();
  const { location, file } = source;
  const { status, fileIndex, sheet, positions, unit, next } = location;
  const details = [];
  if (fileIndex) details.push(t("file", { positions: formatNumber(fileIndex) }));
  if (sheet) details.push(t("sheet", { positions: formatNumber(sheet) }));
  const time = (ms: number) =>
    formatNumber(Math.floor(ms / 60000), { minimumIntegerDigits: 2 }) +
    ":" +
    formatNumber((ms % 60000) / 1000, { minimumIntegerDigits: 2, maximumFractionDigits: 3 });
  if (status !== "read") details.push(t(status));
  else if (location.timeRanges?.length) {
    const times = location.timeRanges.map(
      ({ startMs, endMs }) => time(startMs) + "–" + time(endMs),
    );
    details.push(t("time", { positions: times.join(", ") }));
  } else if (positions.length) {
    const ranges: string[] = [];
    for (let i = 0; i < positions.length; i++) {
      const first = positions[i]!;
      while (positions[i + 1] === positions[i]! + 1) i++;
      const last = positions[i]!;
      ranges.push(
        first === last ? formatNumber(first) : formatNumber(first) + "–" + formatNumber(last),
      );
    }
    details.push(t(unit, { positions: ranges.join(", ") }));
  } else details.push(t("empty"));
  if (next) details.push(t("next", next));
  return (
    <fieldset
      aria-label={t("label")}
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-muted/50 px-3 py-2 text-xs wrap-anywhere text-muted-foreground"
    >
      {file && <span className="font-medium text-foreground">{file.filename}</span>}
      <span>{details.join(" · ")}</span>
    </fieldset>
  );
}

export function KnowledgeSources({ sources }: { sources: KnowledgeSource[] }) {
  const t = useTranslations("agent.knowledge");
  const [expanded, setExpanded] = useState<string>();
  const prefix = useId();
  const normalized = normalizeKnowledgeSources(sources);
  if (!normalized.length) return null;
  return (
    <fieldset
      aria-label={t("sources")}
      className="grid min-w-0 gap-1 rounded-xl border border-border/70 bg-muted/35 p-2 text-xs text-muted-foreground"
    >
      <div className="flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
        <HugeiconsIcon aria-hidden="true" icon={BookOpen02Icon} className="size-3.5 shrink-0" />
        <span>
          {t("sources")} ({normalized.length})
        </span>
      </div>
      {normalized.map(({ documentId, documentName, ordinal, location, excerpt }) => {
        const id = `${prefix}-${documentId}-${ordinal}`;
        const open = expanded === id;
        return (
          <div key={id} className="min-w-0">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-auto w-full justify-between gap-2 px-2 py-1 text-left text-xs whitespace-normal"
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setExpanded(open ? undefined : id)}
            >
              <span className="wrap-anywhere">
                <strong className="font-medium text-foreground">{documentName}</strong> ·{" "}
                <KnowledgeLocation ordinal={ordinal} location={location} />
              </span>
              <HugeiconsIcon
                aria-hidden="true"
                icon={ArrowDown01Icon}
                className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")}
              />
            </Button>
            <p
              id={id}
              hidden={!open}
              className="mt-0.5 rounded-lg bg-background/80 px-2.5 py-2 text-sm wrap-anywhere whitespace-pre-wrap text-foreground"
            >
              {open && excerpt}
            </p>
          </div>
        );
      })}
    </fieldset>
  );
}
