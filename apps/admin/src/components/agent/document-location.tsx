import {
  attachmentLocationSchema,
  messageAttachmentSchema,
  knowledgeSourcesSchema,
} from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import { createContext, useContext, useState, useId } from "react";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../lib/format";
import { KnowledgeLocation } from "./knowledge-location";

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

export function DocumentLocation({ part }: { part: { resultMetadata?: unknown } }) {
  const t = useTranslations("shell.copilot.documentSource");
  const { formatNumber } = useAdminFormat();
  const source = resolveDocumentLocation(part.resultMetadata, useContext(DocumentSources));
  if (!source) return null;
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

export function KnowledgeSources({ part }: { part: { resultMetadata?: unknown } }) {
  const t = useTranslations("agent.knowledge");
  const [expanded, setExpanded] = useState<string>();
  const prefix = useId();
  const sources = knowledgeSourcesSchema.safeParse(part.resultMetadata).data?.sources;
  if (!sources?.length) return null;
  return (
    <fieldset
      aria-label={t("sources")}
      className="grid min-w-0 gap-1 rounded-lg bg-muted/50 p-2 text-xs text-muted-foreground"
    >
      {sources.map(({ documentId, documentName, ordinal, location, excerpt }) => {
        const id = `${prefix}-${documentId}-${ordinal}`;
        const open = expanded === id;
        return (
          <div key={id} className="min-w-0">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-auto w-full justify-start py-1 text-left text-xs whitespace-normal"
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setExpanded(open ? undefined : id)}
            >
              <span className="wrap-anywhere">
                <strong className="font-medium text-foreground">{documentName}</strong> ·{" "}
                <KnowledgeLocation ordinal={ordinal} location={location} />
              </span>
            </Button>
            <p
              id={id}
              hidden={!open}
              className="px-2 py-1 text-sm wrap-anywhere whitespace-pre-wrap text-foreground"
            >
              {open && excerpt}
            </p>
          </div>
        );
      })}
    </fieldset>
  );
}
