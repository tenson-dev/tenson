import type { ApiComponents } from "@workspace/api-client";
import { extractFileExtension } from "@workspace/shared";
import { FileTypeIcon } from "@workspace/ui/blocks/file-type-icon";
import { useId } from "react";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../lib/format";
import { AttachmentDownload } from "./attachment-field";
import { type FileAccess, PreviewName, storedPreview, useFilePreview } from "./file-preview";

interface AttachmentListProps extends FileAccess {
  label: string;
  restricted?: boolean;
  files: readonly ApiComponents["schemas"]["AttachmentItem"][];
}

export function AttachmentList({ label, files, restricted, ...access }: AttachmentListProps) {
  const titleId = useId();
  const preview = useFilePreview(files.map((file) => storedPreview(file, access)));
  const t = useTranslations("transfer");
  const { formatBytes } = useAdminFormat();

  return (
    <section className="min-w-0 space-y-2">
      <h3 id={titleId} className="text-sm font-medium">
        {label}
      </h3>
      {restricted && <p className="text-sm text-muted-foreground">{t("restrictedField")}</p>}
      {!restricted && files.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("noAttachments")}</p>
      )}
      {files.length > 0 && (
        <ul aria-labelledby={titleId} className="divide-y">
          {files.map((file) => (
            <li key={file.id} className="flex items-center gap-3 py-2 text-sm">
              <FileTypeIcon fileName={file.originalName} size={32} />
              <div className="min-w-0 flex-1">
                {preview.canPreview(file.id) ? (
                  <PreviewName name={file.originalName} onClick={() => preview.open(file.id)} />
                ) : (
                  <p className="font-medium wrap-anywhere">{file.originalName}</p>
                )}
                <p className="text-xs text-muted-foreground">
                  {extractFileExtension(file.originalName)?.slice(1).toUpperCase()} ·{" "}
                  {formatBytes(file.sizeBytes)}
                </p>
              </div>
              <AttachmentDownload file={file} requestDownload={access.requestDownload} />
            </li>
          ))}
        </ul>
      )}
      {preview.dialog}
    </section>
  );
}
