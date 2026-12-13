import {
  Download04Icon,
  File02Icon,
  InformationCircleIcon,
  LinkSquare01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { extractFileExtension, FILE_BIZ_TYPES, PERMISSIONS } from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { FileTypeIcon } from "@workspace/ui/blocks/file-type-icon";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { formatApiErrorMessage } from "../../lib/api-error";
import { useAttachmentQueryOptions } from "../../lib/attachment-query";
import { useAdminDateTime } from "../../lib/date";
import { useAdminFormat } from "../../lib/format";
import { Can } from "../can";
import { FileDetailPreview } from "../file-preview";
import { QueryErrorAlert } from "../query-error-alert";

type FileDetail = ApiComponents["schemas"]["FileDetail"];

const badgeVariants = {
  linked: "success",
  unlinked: "secondary",
} as const;

export function FileAssociationBadge({
  status,
  className,
}: {
  status: FileDetail["associationStatus"];
  className?: string;
}) {
  const t = useTranslations("files");
  return (
    <DictBadge variant={badgeVariants[status]} className={className}>
      {t(`states.${status}`)}
    </DictBadge>
  );
}

interface FileDownloadProps {
  onDownload: (id: number) => Promise<boolean>;
  downloadPending: boolean;
}

interface FileDetailSheetProps extends FileDownloadProps {
  fileId?: number;
  onClose: () => void;
}

export function FileDetailSheet({ fileId, onClose, ...download }: FileDetailSheetProps) {
  const t = useTranslations("files");
  return (
    <div className="contents [&>[data-slot=dialog-backdrop]]:backdrop-blur-none">
      <Sheet
        open={fileId !== undefined}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <SheetContent
          initialFocus="content"
          className="outline-none data-[side=right]:w-full data-[side=right]:sm:max-w-md"
        >
          <SheetHeader>
            <SheetTitle>{t("title")}</SheetTitle>
          </SheetHeader>
          {fileId !== undefined && <FileDetailBody fileId={fileId} {...download} />}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function FileDetailBody({
  fileId,
  onDownload,
  downloadPending,
}: FileDownloadProps & { fileId: number }) {
  const t = useTranslations("files");
  const { formatBytes } = useAdminFormat();
  const formatDateTime = useAdminDateTime();
  const query = $api.useQuery(
    "get",
    "/api/files/{id}",
    { params: { path: { id: fileId } } },
    useAttachmentQueryOptions(),
  );
  if (query.isError) {
    return (
      <QueryErrorAlert
        className="m-6"
        message={formatApiErrorMessage(query.error, t("detailsFailed"))}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (query.isPending || query.fetchStatus !== "idle") {
    return <output className="p-6 text-muted-foreground">{t("loading")}</output>;
  }
  const file = query.data;
  return (
    <>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-6 p-6 wrap-anywhere">
          <div className="flex items-center gap-3">
            <FileTypeIcon fileName={file.originalName} size={40} />
            <div className="min-w-0 space-y-0.5">
              <h3 className="font-medium">{file.originalName}</h3>
              <p className="text-xs text-muted-foreground">
                {extractFileExtension(file.originalName)?.slice(1).toUpperCase()} ·{" "}
                {formatBytes(file.sizeBytes)}
              </p>
            </div>
          </div>
          <FileDetailPreview file={file} />
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-x-4 gap-y-3">
            <dt className="text-muted-foreground">{t("source")}</dt>
            <dd>{t(`sources.${file.bizType}`)}</dd>
            <dt className="text-muted-foreground">{t("associationStatus")}</dt>
            <dd>
              <FileAssociationBadge
                status={file.associationStatus}
                className="data-[variant=secondary]:text-foreground/70 data-[variant=warning]:bg-amber-500/10"
              />
            </dd>
            <dt className="text-muted-foreground">{t("uploader")}</dt>
            <dd className="flex flex-wrap items-center gap-1.5">
              <span>{file.uploaderName}</span>
              {file.uploaderArchived ? (
                <DictBadge variant="secondary">{t("archivedUploader")}</DictBadge>
              ) : null}
            </dd>
            <dt className="text-muted-foreground">{t("department")}</dt>
            <dd>{file.deptName}</dd>
            <dt className="text-muted-foreground">{t("uploadedAt")}</dt>
            <dd>{formatDateTime(file.createdAt, t("detailsDatePattern"))}</dd>
          </dl>
          <FileReferences file={file} />
        </div>
      </ScrollArea>
      {file.canDownload && (
        <Can permission={PERMISSIONS.SYSTEM_FILE_DOWNLOAD}>
          <SheetFooter className="sm:items-end">
            <Button disabled={downloadPending} onClick={() => onDownload(file.id)}>
              <HugeiconsIcon icon={Download04Icon} data-icon="inline-start" aria-hidden="true" />
              {t("downloadFile")}
            </Button>
          </SheetFooter>
        </Can>
      )}
    </>
  );
}

function FileReferences({ file }: { file: FileDetail }) {
  const t = useTranslations("files");
  const { formatNumber } = useAdminFormat();
  const formatDateTime = useAdminDateTime();
  // 关联状态覆盖全部引用，计数只包含可读记录。零条可见引用不能解释成文件未被使用。
  const linked = file.associationStatus === "linked";
  const hasVisibleReferences = file.referenceCount > 0;
  return (
    <section className="space-y-3 border-t border-border/70 pt-5">
      <h3 className="flex items-center gap-2 font-medium">
        {t("references")}
        {(!linked || hasVisibleReferences) && (
          <Badge variant="secondary">{formatNumber(file.referenceCount)}</Badge>
        )}
      </h3>
      {linked && file.bizType === FILE_BIZ_TYPES.STANDALONE && (
        <p className="text-muted-foreground">{t("inUseHint")}</p>
      )}
      {hasVisibleReferences && (
        <>
          <ul className="divide-y">
            {file.references.map(({ detailPath, entityName, fieldName, recordNo }) => (
              <li
                key={`${detailPath}/${recordNo}/${fieldName}`}
                className="space-y-2 py-3 first:pt-0 last:pb-0"
              >
                <Link
                  to={detailPath}
                  search={{ recordNo }}
                  aria-label={t("openRecord", { entityName, recordNo })}
                  className="flex items-center gap-3 rounded-xl border p-3 transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <HugeiconsIcon
                    icon={File02Icon}
                    size={24}
                    className="shrink-0"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="font-medium">{entityName}</p>
                    <p className="text-xs text-muted-foreground">{recordNo}</p>
                  </div>
                  <HugeiconsIcon
                    icon={LinkSquare01Icon}
                    size={16}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                </Link>
                <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-4">
                  <dt className="text-muted-foreground">{t("fieldName")}</dt>
                  <dd>{fieldName}</dd>
                </dl>
              </li>
            ))}
          </ul>
          <p className="flex items-start gap-2 border-t border-border/70 pt-4 text-muted-foreground">
            <HugeiconsIcon
              icon={InformationCircleIcon}
              size={16}
              className="mt-0.5 shrink-0"
              aria-hidden="true"
            />
            {t("manageInRecord")}
          </p>
        </>
      )}
      {!linked && (
        <p className="text-muted-foreground">
          {file.bizType === FILE_BIZ_TYPES.STANDALONE
            ? t("standaloneHint")
            : t("unlinkedHint", {
                expiresAt: formatDateTime(file.expiresAt, t("detailsDatePattern")),
              })}
        </p>
      )}
    </section>
  );
}
