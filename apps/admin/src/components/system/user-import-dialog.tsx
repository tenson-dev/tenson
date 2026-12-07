import { Download04Icon, FileExportIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@workspace/ui/components/button";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import {
  FileInput,
  FileInputDropzone,
  FileInputItem,
  FileInputItemRemove,
  FileInputList,
  FileInputTrigger,
  formatFileSize,
} from "@workspace/ui/components/file-input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import { useState } from "react";
import { toast } from "sonner";

import { apiFetchClient } from "../../lib/api";
import { parseContentDispositionFileName, triggerBrowserBlobDownload } from "../../lib/download";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../lib/query-keys";
import { FormDialog } from "../form-dialog";

const XLSX_ACCEPT = ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const MAX_IMPORT_FILE_SIZE_BYTES = 10 * 1024 * 1024;

export interface UserImportErrorItem {
  readonly rowNumber: number;
  readonly field: string;
  readonly fieldLabel: string;
  readonly value: string;
  readonly message: string;
}

export interface UserImportFailureState {
  readonly message: string;
  readonly totalRows: number;
  readonly failedRowCount: number;
  readonly errorCount: number;
  readonly errors: readonly UserImportErrorItem[];
  readonly errorsTruncated: boolean;
  readonly errorReportFileId: number | null;
  readonly errorReportFileName: string | null;
}

export function isValidUserImportFile(file: File): { ok: true } | { ok: false; reason: string } {
  if (!file.name.toLowerCase().endsWith(".xlsx")) {
    return { ok: false, reason: "仅支持上传 .xlsx 格式的 Excel 文件" };
  }
  if (file.size <= 0) {
    return { ok: false, reason: "所选文件为空，请重新选择" };
  }
  if (file.size > MAX_IMPORT_FILE_SIZE_BYTES) {
    return { ok: false, reason: "单个导入文件大小不能超过 10 MB" };
  }
  return { ok: true };
}

export interface UserImportDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function UserImportDialog({ open, onOpenChange }: UserImportDialogProps) {
  const queryClient = useQueryClient();
  const [files, setFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [downloadingErrorReport, setDownloadingErrorReport] = useState(false);
  const [failure, setFailure] = useState<UserImportFailureState | null>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && submitting) return;
    if (!nextOpen) {
      setFiles([]);
      setFailure(null);
    }
    onOpenChange(nextOpen);
  };

  const handleDownloadTemplate = async () => {
    if (downloadingTemplate) return;
    setDownloadingTemplate(true);
    try {
      const response = await fetch("/api/users/import/template", {
        method: "GET",
        credentials: "include",
      });
      if (!response.ok) {
        let errorMsg = `下载导入模板失败（HTTP ${response.status}）`;
        try {
          const payload = (await response.json()) as { message?: string };
          if (payload.message) errorMsg = payload.message;
        } catch {
          // Ignore non-JSON error body.
        }
        toast.error(errorMsg);
        return;
      }

      const blob = await response.blob();
      const fileName = parseContentDispositionFileName(
        response.headers.get("content-disposition"),
        "用户导入模板.xlsx",
      );
      triggerBrowserBlobDownload(blob, fileName);
      toast.success(`已下载模板「${fileName}」`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "下载导入模板失败");
    } finally {
      setDownloadingTemplate(false);
    }
  };

  const handleDownloadErrorReport = async (fileId: number) => {
    if (downloadingErrorReport) return;
    setDownloadingErrorReport(true);
    try {
      const { data, error } = await apiFetchClient.GET(
        "/api/users/import/error-reports/{fileId}/download-url",
        {
          params: { path: { fileId } },
        },
      );
      if (error || !data) {
        const msg =
          error &&
          typeof error === "object" &&
          "message" in error &&
          typeof error.message === "string"
            ? error.message
            : "获取错误报告下载链接失败";
        toast.error(msg);
        return;
      }
      window.open(data.downloadUrl, "_blank", "noopener,noreferrer");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "获取错误报告下载链接失败");
    } finally {
      setDownloadingErrorReport(false);
    }
  };

  const handleSubmit = async () => {
    const file = files[0];
    if (!file) {
      toast.error("请先选择要导入的 .xlsx 文件");
      return;
    }

    const validation = isValidUserImportFile(file);
    if (!validation.ok) {
      toast.error(validation.reason);
      return;
    }

    setSubmitting(true);
    setFailure(null);
    try {
      const formData = new FormData();
      formData.append("file", file);

      const response = await fetch("/api/users/import", {
        method: "POST",
        credentials: "include",
        body: formData,
      });

      if (response.status === 422) {
        const payload = (await response.json()) as Partial<UserImportFailureState>;
        const nextFailure: UserImportFailureState = {
          message: payload.message ?? "导入数据存在校验错误，未写入任何数据",
          totalRows: payload.totalRows ?? 0,
          failedRowCount: payload.failedRowCount ?? 0,
          errorCount: payload.errorCount ?? payload.errors?.length ?? 0,
          errors: payload.errors ?? [],
          errorsTruncated: Boolean(payload.errorsTruncated),
          errorReportFileId: payload.errorReportFileId ?? null,
          errorReportFileName: payload.errorReportFileName ?? null,
        };
        setFailure(nextFailure);
        toast.error(nextFailure.message);
        return;
      }

      if (!response.ok) {
        let errorMsg = `批量导入失败（HTTP ${response.status}）`;
        try {
          const payload = (await response.json()) as { message?: string };
          if (payload.message) errorMsg = payload.message;
        } catch {
          // Ignore non-JSON error body.
        }
        toast.error(errorMsg);
        return;
      }

      const successPayload = (await response.json()) as { importedCount?: number };
      const importedCount = successPayload.importedCount ?? 0;
      await invalidateQueryScope(queryClient, INVALIDATE_SCOPES.users);
      toast.success(`成功导入 ${importedCount} 名用户`);
      setFiles([]);
      setFailure(null);
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "批量导入失败，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FormDialog
      contentClassName="sm:max-w-2xl"
      description="请先下载标准模板并按「填写说明」工作表规范录入数据。导入采用原子校验：任一行出错将零写入并提供可下载的错误明细报告。"
      onOpenChange={handleOpenChange}
      onSubmit={handleSubmit}
      open={open}
      pending={submitting}
      submitDisabled={files.length === 0}
      submitLabel="开始导入"
      submitPendingLabel="校验与导入中..."
      title="批量导入用户"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2.5 text-xs">
          <div className="space-y-0.5">
            <div className="font-medium text-foreground">步骤 1：下载标准导入模板</div>
            <div className="text-muted-foreground">
              模板包含标准列头、示例数据，以及当前有效的部门、角色与字典可选值说明。
            </div>
          </div>
          <Button
            disabled={downloadingTemplate}
            onClick={() => {
              void handleDownloadTemplate();
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            <HugeiconsIcon
              aria-hidden
              className="mr-1 size-3.5"
              icon={Download04Icon}
              strokeWidth={2}
            />
            {downloadingTemplate ? "下载中..." : "下载导入模板"}
          </Button>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-foreground">
            步骤 2：上传填写完成的 .xlsx 文件
          </div>
          <FileInput
            accept={XLSX_ACCEPT}
            disabled={submitting}
            maxFiles={1}
            maxSize={MAX_IMPORT_FILE_SIZE_BYTES}
            multiple={false}
            onReject={() => {
              toast.error("文件不符合上传要求，请选择不超过 10 MB 的 .xlsx 文件");
            }}
            onValueChange={(nextFiles) => {
              setFiles(nextFiles.slice(0, 1));
              setFailure(null);
            }}
            value={files}
          >
            <FileInputDropzone className="min-h-28 flex-col gap-2 py-5 text-center">
              <HugeiconsIcon
                aria-hidden
                className="size-6 text-muted-foreground"
                icon={FileExportIcon}
                strokeWidth={1.8}
              />
              <div className="space-y-0.5 text-xs">
                <p className="font-medium text-foreground">将 .xlsx 文件拖拽至此，或点击选择</p>
                <p className="text-muted-foreground">
                  仅支持 .xlsx 格式，单次最多 5,000 行，文件不超过 10 MB
                </p>
              </div>
              <FileInputTrigger>选择 .xlsx 文件</FileInputTrigger>
            </FileInputDropzone>

            <FileInputList aria-label="待导入文件列表" className="mt-2">
              <FileInputItem>
                {({ file }) => (
                  <>
                    <span className="min-w-0 flex-1 truncate" title={file.name}>
                      {file.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {formatFileSize(file.size, "zh-CN")}
                    </span>
                    <FileInputItemRemove aria-label={`移除待导入文件 ${file.name}`} />
                  </>
                )}
              </FileInputItem>
            </FileInputList>
          </FileInput>
        </div>

        {failure ? (
          <div className="space-y-2.5 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <DictBadge variant="destructive">校验失败 · 零数据写入</DictBadge>
                <span className="font-medium text-foreground">
                  共 {failure.totalRows} 行，{failure.failedRowCount} 行出错（{failure.errorCount}{" "}
                  处错误）
                </span>
              </div>

              {failure.errorReportFileId !== null ? (
                <Button
                  disabled={downloadingErrorReport}
                  onClick={() => {
                    void handleDownloadErrorReport(failure.errorReportFileId!);
                  }}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  <HugeiconsIcon
                    aria-hidden
                    className="mr-1 size-3.5"
                    icon={Download04Icon}
                    strokeWidth={2}
                  />
                  {downloadingErrorReport ? "签发中..." : "下载错误报告 (.xlsx)"}
                </Button>
              ) : null}
            </div>

            {failure.errors.length > 0 ? (
              <div className="max-h-56 overflow-y-auto rounded-md border bg-background">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="h-9 px-2.5 text-xs">行号</TableHead>
                      <TableHead className="h-9 px-2.5 text-xs">字段</TableHead>
                      <TableHead className="h-9 px-2.5 text-xs">当前值</TableHead>
                      <TableHead className="h-9 px-2.5 text-xs">错误原因</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {failure.errors.map((err, idx) => (
                      <TableRow key={`${err.rowNumber}-${err.field}-${idx}`}>
                        <TableCell className="px-2.5 py-1.5 font-mono text-xs">
                          第 {err.rowNumber} 行
                        </TableCell>
                        <TableCell className="px-2.5 py-1.5 text-xs font-medium">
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
              </div>
            ) : null}

            {failure.errorsTruncated ? (
              <p className="text-[11px] text-muted-foreground">
                页面仅展示前 {failure.errors.length} 条错误明细，请点击「下载错误报告
                (.xlsx)」查看完整失败行清单。
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </FormDialog>
  );
}
