import { Download04Icon, FileExportIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  DEFAULT_MAX_IMPORT_ROWS,
  XLSX_ACCEPT_ATTRIBUTE,
} from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import {
  FileInput,
  FileInputDropzone,
  FileInputItem,
  FileInputItemRemove,
  FileInputList,
  FileInputTrigger,
} from "@workspace/ui/components/file-input";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import { toast } from "@workspace/ui/components/toast";

import { apiFetchClient } from "../../lib/api";
import { useBinaryDownload, useControlledDownload } from "../../lib/file-transfer";
import { useAdminFormat } from "../../lib/format";
import {
  isValidUserImportFile,
  type UserImportErrorItem,
  type UserImportFailureState,
  useUserImportController,
} from "../../lib/user-import-controller";
import { FormDialog } from "../form-dialog";

export { isValidUserImportFile, type UserImportErrorItem, type UserImportFailureState };

const MAX_IMPORT_MB = Math.max(1, Math.round(DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES / (1024 * 1024)));

export interface UserImportDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function UserImportDialog(props: UserImportDialogProps) {
  if (!props.open) return null;
  return <UserImportDialogBody {...props} />;
}

function UserImportDialogBody({ open, onOpenChange }: UserImportDialogProps) {
  const { formatBytes, formatNumber } = useAdminFormat();
  const controller = useUserImportController({
    onCompleted: () => onOpenChange(false),
  });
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
      url: "/api/users/import/template",
      fallbackFileName: "用户导入模板.xlsx",
      errorPrefix: "下载导入模板失败",
      successMessage: (fileName) => `已下载模板「${fileName}」`,
    });
  };

  const handleDownloadErrorReport = async (fileId: number) => {
    await errorReportDownload.download(
      fileId,
      () =>
        apiFetchClient.GET("/api/users/import/error-reports/{fileId}/download-url", {
          params: { path: { fileId } },
        }),
      { fallbackError: "获取错误报告下载链接失败" },
    );
  };

  const failure = controller.failure;

  return (
    <FormDialog
      contentClassName="sm:max-w-2xl"
      description="请先下载标准模板并按「填写说明」工作表规范录入数据。导入采用原子校验：任一行出错将零写入并提供可下载的错误明细报告。"
      onOpenChange={handleOpenChange}
      onSubmit={() => {
        void controller.submit();
      }}
      open={open}
      pending={controller.submitting}
      submitDisabled={controller.files.length === 0}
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
            disabled={templateDownload.pending}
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
            {templateDownload.pending ? "下载中..." : "下载导入模板"}
          </Button>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-foreground">
            步骤 2：上传填写完成的 .xlsx 文件
          </div>
          <FileInput
            accept={XLSX_ACCEPT_ATTRIBUTE}
            disabled={controller.submitting}
            maxFiles={1}
            maxSize={DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES}
            multiple={false}
            onReject={() => {
              toast.error(`文件不符合上传要求，请选择不超过 ${MAX_IMPORT_MB} MB 的 .xlsx 文件`);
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
                <p className="font-medium text-foreground">将 .xlsx 文件拖拽至此，或点击选择</p>
                <p className="text-muted-foreground">
                  仅支持 .xlsx 格式，单次最多 {formatNumber(DEFAULT_MAX_IMPORT_ROWS)} 行，文件不超过{" "}
                  {MAX_IMPORT_MB} MB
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
                      {formatBytes(file.size)}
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
                  disabled={errorReportDownload.pending}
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
                  {errorReportDownload.pending ? "签发中..." : "下载错误报告 (.xlsx)"}
                </Button>
              ) : null}
            </div>

            {failure.errors.length > 0 ? (
              <ScrollArea className="max-h-56 rounded-lg border bg-background">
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
              </ScrollArea>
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
