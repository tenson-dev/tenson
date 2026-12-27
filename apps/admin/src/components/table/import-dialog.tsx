import { FileExportIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  DEFAULT_MAX_IMPORT_ROWS,
  type ImportConflictPolicy,
  MAX_IMPORT_ROW_POSITIONS,
  XLSX_ACCEPT_ATTRIBUTE,
} from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { FieldTitle } from "@tenson/ui/components/field";
import {
  FileInput,
  FileInputDropzone,
  FileInputItem,
  FileInputItemRemove,
  FileInputList,
  FileInputTrigger,
} from "@tenson/ui/components/file-input";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tenson/ui/components/table";
import { toast } from "@tenson/ui/components/toast";
import { type ReactNode, useId, useState } from "react";
import { useTranslations } from "use-intl";

import {
  type ControlledDownloadResult,
  type ExcelTemplatePath,
  useBinaryDownload,
  useControlledDownload,
} from "../../lib/api/file-transfer";
import type { AppQueryKey } from "../../lib/api/query-keys";
import { type ImportControllerPorts, useImportController } from "../../lib/excel/import-controller";
import { useAdminFormat } from "../../lib/i18n/format";
import { DownloadButton } from "../attachments/download-button";
import { FormDialog } from "../form/form-dialog";

const MAX_IMPORT_MB = Math.max(1, Math.round(DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES / (1024 * 1024)));

export interface ImportDialogProps {
  readonly history?: ReactNode;
  readonly templateUrl: ExcelTemplatePath;
  readonly requestImport: ImportControllerPorts["requestImport"];
  readonly requestJobStatus?: ImportControllerPorts["requestJobStatus"];
  readonly policies?: readonly ImportConflictPolicy[];
  readonly canUpdate?: boolean;
  readonly title: string;
  readonly description: string;
  readonly templateHelp: string;
  readonly templateFileName: string;
  readonly requestReport: (fileId: number) => Promise<ControlledDownloadResult>;
  readonly invalidateKeys: readonly AppQueryKey[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function ImportDialog(props: ImportDialogProps) {
  if (!props.open) return null;
  return <ImportDialogBody {...props} />;
}

function ImportDialogBody({
  open,
  onOpenChange,
  history,
  templateUrl,
  requestImport,
  requestJobStatus,
  policies = ["error"],
  canUpdate = false,
  title,
  description,
  templateHelp,
  templateFileName,
  requestReport,
  invalidateKeys,
}: ImportDialogProps) {
  const tSystem = useTranslations("system");
  const policyLabel = useId();
  const uploadLabel = useId();
  const [policy, setPolicy] = useState<ImportConflictPolicy>("error");
  const available = policies.filter((item) => item !== "update" || canUpdate);
  if (policy !== "error" && !available.includes(policy)) setPolicy("error");
  const { formatBytes } = useAdminFormat();
  const controller = useImportController({ requestImport, requestJobStatus, invalidateKeys });
  const templateDownload = useBinaryDownload();
  const errorReportDownload = useControlledDownload<number>();

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !controller.canClose()) return;
    if (!nextOpen) {
      controller.reset();
    }
    onOpenChange(nextOpen);
  };

  const handleDownloadTemplate = async () => {
    await templateDownload.download({
      url: templateUrl,
      fallbackFileName: templateFileName,
      errorPrefix: tSystem("imports.templateFailed"),
      successMessage: (fileName) => tSystem("imports.templateDownloaded", { fileName }),
    });
  };

  const handleDownloadErrorReport = async (fileId: number) => {
    await errorReportDownload.download(fileId, () => requestReport(fileId), {
      fallbackError: tSystem("imports.reportLinkFailed"),
    });
  };

  const failure = controller.failure;
  const reportId = failure?.errorReportFileId;

  return (
    <FormDialog
      contentClassName="max-h-[85vh] sm:max-w-2xl"
      description={description}
      isDirty={() => !controller.success && (controller.files.length > 0 || policy !== "error")}
      cancelLabel={controller.success ? tSystem("imports.close") : undefined}
      onOpenChange={handleOpenChange}
      onSubmit={() => {
        void controller.submit(policy);
      }}
      open={open}
      pending={controller.submitting}
      submitDisabled={controller.files.length === 0}
      submitLabel={tSystem("imports.start")}
      submitPendingLabel={tSystem("imports.validating")}
      title={title}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2.5 text-xs">
          <div className="space-y-0.5">
            <div className="font-medium text-foreground">{tSystem("imports.stepDownload")}</div>
            <div className="text-muted-foreground">{templateHelp}</div>
          </div>
          <DownloadButton disabled={templateDownload.pending} onDownload={handleDownloadTemplate}>
            {templateDownload.pending
              ? tSystem("imports.downloading")
              : tSystem("imports.download")}
          </DownloadButton>
        </div>

        {available.length > 1 ? (
          <div className="space-y-2">
            <FieldTitle id={policyLabel}>{tSystem("importPolicy.title")}</FieldTitle>
            <SegmentedControl<ImportConflictPolicy>
              aria-labelledby={policyLabel}
              disabled={controller.submitting}
              onValueChange={(next) => {
                if (next) setPolicy(next);
              }}
              value={policy}
            >
              <SegmentedControlIndicator />
              {available.map((item) => (
                <SegmentedControlItem key={item} value={item}>
                  {tSystem(`importPolicy.label.${item}`)}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
            <p className="text-xs text-muted-foreground">
              {tSystem(`importPolicy.help.${policy}`)}
            </p>
          </div>
        ) : null}
        <div className="space-y-2">
          <FieldTitle id={uploadLabel} required>
            {tSystem("imports.stepUpload")}
          </FieldTitle>
          <FileInput
            aria-labelledby={uploadLabel}
            accept={XLSX_ACCEPT_ATTRIBUTE}
            disabled={controller.submitting}
            maxFiles={1}
            maxSize={DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES}
            multiple={false}
            onReject={() => {
              toast.error(tSystem("imports.invalidFile", { maxMb: MAX_IMPORT_MB }));
            }}
            onValueChange={(nextFiles) => {
              controller.selectFiles(nextFiles);
            }}
            value={[...controller.files]}
          >
            <FileInputDropzone className="min-h-28 flex-col gap-2 py-5 text-center">
              <HugeiconsIcon
                aria-hidden
                className="size-6 text-muted-foreground"
                icon={FileExportIcon}
                strokeWidth={1.8}
              />
              <div className="space-y-0.5 text-xs">
                <p className="font-medium text-foreground">{tSystem("imports.dropzone")}</p>
                <p className="text-muted-foreground">
                  {tSystem("imports.fileLimits", {
                    maxRows: DEFAULT_MAX_IMPORT_ROWS,
                    lastRow: MAX_IMPORT_ROW_POSITIONS + 1,
                    maxMb: MAX_IMPORT_MB,
                  })}
                </p>
              </div>
              <FileInputTrigger>{tSystem("imports.chooseFile")}</FileInputTrigger>
            </FileInputDropzone>

            <FileInputList aria-label={tSystem("imports.selectedFiles")} className="mt-2">
              <FileInputItem>
                {({ file }) => (
                  <>
                    <span className="min-w-0 flex-1 truncate" title={file.name}>
                      {file.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {formatBytes(file.size)}
                    </span>
                    <FileInputItemRemove
                      aria-label={tSystem("imports.removeFile", { fileName: file.name })}
                    />
                  </>
                )}
              </FileInputItem>
            </FileInputList>
          </FileInput>
        </div>

        {controller.asyncJob ? (
          <output
            aria-live="polite"
            className="block space-y-2 rounded-lg border bg-muted/30 p-3 text-xs"
            data-testid="import-async-progress"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground">
                {controller.asyncJob.phase === "validating"
                  ? tSystem("imports.asyncValidating", {
                      processedRows: controller.asyncJob.processedRows,
                    })
                  : controller.asyncJob.phase === "committing" &&
                      controller.asyncJob.totalRows !== null &&
                      controller.asyncJob.totalRows > 0
                    ? tSystem("imports.asyncCommitting", {
                        processedRows: controller.asyncJob.processedRows,
                        totalRows: controller.asyncJob.totalRows,
                      })
                    : tSystem("imports.asyncQueued")}
              </span>
              {controller.asyncJob.phase === "committing" &&
              controller.asyncJob.totalRows !== null &&
              controller.asyncJob.totalRows > 0 ? (
                <span className="font-mono text-muted-foreground">
                  {Math.min(
                    100,
                    Math.round(
                      (controller.asyncJob.processedRows / controller.asyncJob.totalRows) * 100,
                    ),
                  )}
                  %
                </span>
              ) : null}
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary transition-all duration-300"
                style={{
                  width:
                    controller.asyncJob.phase === "committing" &&
                    controller.asyncJob.totalRows !== null &&
                    controller.asyncJob.totalRows > 0
                      ? `${Math.min(100, Math.round((controller.asyncJob.processedRows / controller.asyncJob.totalRows) * 100))}%`
                      : "35%",
                }}
              />
            </div>
          </output>
        ) : null}

        {controller.success ? (
          <output className="text-sm font-medium">
            {tSystem("imports.success", controller.success)}
          </output>
        ) : null}

        {failure ? (
          <div className="space-y-2.5 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <DictBadge variant="destructive">{tSystem("imports.validationFailed")}</DictBadge>
                <span className="font-medium text-foreground">
                  {tSystem("imports.validationSummary", {
                    totalRows: failure.totalRows,
                    failedRows: failure.failedRowCount,
                    errorCount: failure.errorCount,
                  })}
                </span>
              </div>

              {reportId != null ? (
                <DownloadButton
                  disabled={errorReportDownload.pending}
                  onDownload={() => handleDownloadErrorReport(reportId)}
                >
                  {errorReportDownload.pending
                    ? tSystem("imports.preparingReport")
                    : tSystem("imports.downloadReport")}
                </DownloadButton>
              ) : null}
            </div>

            {failure.errorReportUploadFailed ? (
              <output className="block text-xs text-destructive">
                {tSystem("imports.reportUnavailable")}
              </output>
            ) : null}

            {failure.errors.length > 0 ? (
              <ScrollArea className="max-h-56 rounded-lg border bg-background">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="h-9 px-2.5 text-xs whitespace-nowrap">
                        {tSystem("imports.rowNumber")}
                      </TableHead>
                      <TableHead className="h-9 px-2.5 text-xs whitespace-nowrap">
                        {tSystem("imports.field")}
                      </TableHead>
                      <TableHead className="h-9 px-2.5 text-xs">
                        {tSystem("imports.value")}
                      </TableHead>
                      <TableHead className="h-9 px-2.5 text-xs">
                        {tSystem("imports.reason")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {failure.errors.map((err, idx) => (
                      <TableRow key={`${err.rowNumber}-${err.field}-${idx}`}>
                        <TableCell className="px-2.5 py-1.5 font-mono text-xs whitespace-nowrap">
                          {tSystem("imports.row", { row: err.rowNumber })}
                        </TableCell>
                        <TableCell className="px-2.5 py-1.5 text-xs font-medium whitespace-nowrap">
                          {err.fieldLabel}
                        </TableCell>
                        <TableCell className="max-w-36 truncate px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
                          {err.value || "-"}
                        </TableCell>
                        <TableCell className="px-2.5 py-1.5 text-xs whitespace-normal text-destructive">
                          {err.message}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            ) : null}

            {failure.errorsTruncated ? (
              <p className="text-[11px] text-muted-foreground">
                {tSystem("imports.truncated", { count: failure.errors.length })}
              </p>
            ) : null}
          </div>
        ) : null}
        {!controller.files.length && history}
      </div>
    </FormDialog>
  );
}
