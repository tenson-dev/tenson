import { attachmentLocationSchema, messageAttachmentSchema, PERMISSIONS } from "@workspace/shared";
import { createContext, useContext } from "react";
import { useTranslations } from "use-intl";

import { useHasPermission } from "../../lib/authz";
import { useAdminFormat } from "../../lib/format";

export const DocumentSources = createContext<ReadonlyMap<string, unknown>>(new Map());

export function DocumentLocation({ part }: { part: { resultMetadata?: unknown } }) {
  const t = useTranslations("shell.copilot.documentSource");
  const { formatNumber } = useAdminFormat();
  const canRead = useHasPermission(PERMISSIONS.SYSTEM_FILE_DOWNLOAD);
  const sources = useContext(DocumentSources);
  const location = attachmentLocationSchema.safeParse(part.resultMetadata).data;
  if (!location) return null;
  const { status, messageId, fileIndex, sheet, positions, unit, next } = location;
  const files = messageId && sources.get(messageId);
  // Resolve names only from this page's authorized User messages. Tool
  // coordinates outlive a download permission, and may precede this page.
  const file =
    fileIndex && Array.isArray(files)
      ? messageAttachmentSchema.safeParse(files[fileIndex - 1]).data
      : undefined;
  if (!canRead || (fileIndex && files && !file)) return null;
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
