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
import { QueryErrorAlert } from "../query-error-alert";

type FileDetail = ApiComponents["schemas"]["FileDetail"];

const badgeVariants = {
  linked: "success",
  unlinked: "secondary",
  pending_cleanup: "warning",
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
          className="outline-none data-[side=right]:w-full data-[side=right]:sm:max-w-[33.5rem] [&>button]:top-5.5 [&>button]:right-6 [&>button]:size-9"
        >
          <SheetHeader className="mx-6 shrink-0 border-b px-0 py-6 pr-10 sm:mx-7">
            <SheetTitle className="text-2xl font-semibold">{t("title")}</SheetTitle>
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
        <div className="space-y-7 p-5 text-base wrap-anywhere sm:space-y-8 sm:p-7 sm:text-lg">
          <div className="flex items-center gap-4">
            <FileTypeIcon fileName={file.originalName} size={64} />
            <div className="min-w-0 space-y-1">
              <h3 className="text-xl font-semibold">{file.originalName}</h3>
              <p className="text-muted-foreground">
                {extractFileExtension(file.originalName)?.slice(1).toUpperCase()} ·{" "}
                {formatBytes(file.sizeBytes)}
              </p>
            </div>
          </div>
          <dl className="grid grid-cols-[minmax(6rem,0.9fr)_2fr] items-center gap-4 [&>dt]:text-base">
            <dt className="text-muted-foreground">{t("source")}</dt>
            <dd>{t(`sources.${file.bizType}`)}</dd>
            <dt className="text-muted-foreground">{t("associationStatus")}</dt>
            <dd>
              <FileAssociationBadge status={file.associationStatus} className="px-3 py-1 text-sm" />
            </dd>
            <dt className="text-muted-foreground">{t("uploader")}</dt>
            <dd>{file.uploaderName}</dd>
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
          <SheetFooter className="shrink-0 border-t p-5 sm:p-6.5">
            <Button
              className="h-12 gap-2 text-lg sm:h-13"
              disabled={downloadPending}
              onClick={() => onDownload(file.id)}
            >
              <HugeiconsIcon icon={Download04Icon} className="size-5" aria-hidden="true" />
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
    <section className="space-y-6 border-t pt-5">
      <h3 className="flex items-center gap-2 text-xl font-semibold">
        {t("references")}
        {(!linked || hasVisibleReferences) && (
          <Badge variant="secondary" className="h-6 text-sm">
            {formatNumber(file.referenceCount)}
          </Badge>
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
                className="space-y-4 py-5 first:pt-0 last:pb-0"
              >
                <Link
                  to={detailPath}
                  search={{ recordNo }}
                  aria-label={t("openRecord", { entityName, recordNo })}
                  className="flex items-center gap-4 rounded-xl border px-4 py-3 transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring sm:px-5"
                >
                  <HugeiconsIcon
                    icon={File02Icon}
                    size={40}
                    className="shrink-0"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="font-semibold">{entityName}</p>
                    <p className="text-sm text-muted-foreground sm:text-base">{recordNo}</p>
                  </div>
                  <HugeiconsIcon
                    icon={LinkSquare01Icon}
                    size={20}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                </Link>
                <dl className="grid grid-cols-[minmax(6rem,0.9fr)_2fr] items-center gap-4 [&>dt]:text-base">
                  <dt className="text-muted-foreground">{t("fieldName")}</dt>
                  <dd>{fieldName}</dd>
                </dl>
              </li>
            ))}
          </ul>
          <p className="flex items-start gap-2 border-t pt-5 text-base text-muted-foreground">
            <HugeiconsIcon
              icon={InformationCircleIcon}
              size={20}
              className="shrink-0"
              aria-hidden="true"
            />
            {t("manageInRecord")}
          </p>
        </>
      )}
      {!linked && (
        <p className="text-muted-foreground">
          {file.associationStatus === "pending_cleanup"
            ? t("cleanupHint")
            : file.bizType === FILE_BIZ_TYPES.STANDALONE
              ? t("standaloneHint")
              : t("unlinkedHint", {
                  expiresAt: formatDateTime(file.expiresAt, t("detailsDatePattern")),
                })}
        </p>
      )}
    </section>
  );
}
