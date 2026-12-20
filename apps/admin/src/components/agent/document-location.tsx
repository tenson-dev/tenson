import { attachmentLocationSchema, messageAttachmentSchema } from "@tenson/shared";
import { createContext, useContext } from "react";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../lib/format";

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
