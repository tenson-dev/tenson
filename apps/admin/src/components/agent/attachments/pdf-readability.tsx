import type { ApiComponents } from "@tenson/api-client";
import { useLocale, useTranslations } from "use-intl";

import { useAdminFormat } from "../../../lib/i18n/format";

type Status = ApiComponents["schemas"]["AgentAttachmentStatus"];
type Props = {
  facts: Extract<Status["facts"], { kind: "pdf" }>;
  mode?: Status["processingMode"];
};

export function PdfReadability({ facts: { pages, textPages }, mode }: Props) {
  const t = useTranslations("shell.copilot");
  const locale = useLocale();
  const { formatNumber } = useAdminFormat();
  const missing: string[] = [];
  if (
    (mode === "pdfImages" || (mode === "pdfText" && textPages.length)) &&
    textPages.length < pages
  ) {
    // Collapse consecutive scans into ranges while keeping the original
    // page numbers the User will see in the PDF viewer.
    const readable = new Set(textPages);
    for (let page = 1; page <= pages; page++) {
      if (readable.has(page)) continue;
      const start = page;
      while (page < pages && !readable.has(page + 1)) page++;
      missing.push(
        start === page ? formatNumber(page) : formatNumber(start) + "–" + formatNumber(page),
      );
    }
  }
  return (
    <span className="block text-xs wrap-anywhere whitespace-normal text-muted-foreground">
      {t("pdfReadability", {
        total: formatNumber(pages),
        readable: formatNumber(textPages.length),
      })}
      {missing.length > 0 && (
        <span className="block">
          {t(mode === "pdfImages" ? "pdfImagePages" : "pdfMissingPages", {
            pages: missing.join(locale === "en-US" ? ", " : "、"),
          })}
        </span>
      )}
    </span>
  );
}
