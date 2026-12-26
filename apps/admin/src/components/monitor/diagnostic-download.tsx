import { Download04Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@tenson/ui/components/button";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api/api-action";
import {
  parseContentDispositionFileName,
  triggerBrowserBlobDownload,
} from "../../lib/api/file-transfer";

type OrphanExport = { id: string; format: "json" | "csv" };

export function DiagnosticDownload({ sample }: { sample?: OrphanExport }) {
  const t = useTranslations("diagnostics");
  const { run, pending } = useApiAction();

  function download() {
    void run(
      async (api) => {
        // Preserve the attachment bytes for both media types, including server-side CSV escaping.
        const result = sample
          ? await api.GET("/api/monitor/diagnostics/storage-inspections/{id}/export", {
              params: { path: { id: sample.id }, query: { format: sample.format } },
              parseAs: "blob",
            })
          : await api.POST("/api/monitor/diagnostics/snapshot", { parseAs: "blob" });
        if (result.data) {
          const filename = parseContentDispositionFileName(
            result.response.headers.get("content-disposition"),
            sample
              ? `tenson-orphans-${sample.id}.${sample.format}`
              : `tenson-diagnostic-snapshot-${Date.now()}.json`,
          );
          triggerBrowserBlobDownload(result.data, filename);
        }
        return result;
      },
      { fallbackError: t("exportFailed"), networkError: t("exportFailed") },
    );
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending}
      aria-busy={pending}
      onClick={download}
    >
      <HugeiconsIcon aria-hidden icon={Download04Icon} size={14} />
      {sample ? t("exportSample", { format: sample.format.toUpperCase() }) : t("exportSnapshot")}
    </Button>
  );
}
