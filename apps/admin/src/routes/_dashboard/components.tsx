import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@workspace/shared";
import { DateTimePicker } from "@workspace/ui/blocks/datetime-picker";
import { PhoneInput } from "@workspace/ui/blocks/phone-input";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card";
import { FieldLabel, FieldTitle } from "@workspace/ui/components/field";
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
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { TimeInput } from "@workspace/ui/components/time-input";
import { type ReactNode, useState } from "react";

import { Can } from "../../components/can";
import {
  ControlledFileUploader,
  type UploadedFileItem,
} from "../../components/controlled-file-uploader";

export const Route = createFileRoute("/_dashboard/components")({
  head: () => ({ meta: [{ title: "组件展示 | TanStack Admin" }] }),
  component: ComponentShowcase,
});

type ViewMode = "list" | "grid" | "board";

function ComponentShowcase() {
  const [viewMode, setViewMode] = useState<ViewMode | null>("list");
  const [time, setTime] = useState<string | null>("09:30:15");
  const [dateTime, setDateTime] = useState("2026-12-06T14:30:15");
  const [phone, setPhone] = useState<string | null>(null);

  return (
    <div className="mx-auto flex w-full flex-col gap-6 py-6 lg:py-8">
      <h1 className="text-2xl font-semibold tracking-tight">组件展示</h1>

      <div className="grid gap-4 lg:grid-cols-2">
        <ComponentExample title="Segmented Control" value={viewMode}>
          <FieldTitle id="showcase-view-label">视图模式</FieldTitle>
          <SegmentedControl<ViewMode>
            aria-labelledby="showcase-view-label"
            className="w-fit"
            onValueChange={setViewMode}
            value={viewMode}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="list">列表</SegmentedControlItem>
            <SegmentedControlItem value="grid">网格</SegmentedControlItem>
            <SegmentedControlItem value="board">看板</SegmentedControlItem>
          </SegmentedControl>
        </ComponentExample>

        <ComponentExample title="Time Input" value={time}>
          <FieldTitle id="showcase-time-label">开始时间</FieldTitle>
          <TimeInput
            aria-labelledby="showcase-time-label"
            className="w-fit"
            granularity="second"
            hourCycle={24}
            onValueChange={setTime}
            value={time}
          />
        </ComponentExample>

        <ComponentExample title="DateTimePicker" value={dateTime}>
          <FieldLabel htmlFor="showcase-datetime">计划时间</FieldLabel>
          <DateTimePicker
            className="max-w-xs"
            id="showcase-datetime"
            onValueChange={setDateTime}
            showSeconds
            value={dateTime}
          />
        </ComponentExample>

        <ComponentExample title="PhoneInput" value={phone}>
          <FieldLabel htmlFor="showcase-phone">手机号</FieldLabel>
          <PhoneInput
            className="max-w-xs"
            defaultCountry="CN"
            id="showcase-phone"
            onValueChange={setPhone}
            placeholder="输入手机号"
            showFlags
            value={phone}
          />
        </ComponentExample>

        <FileInputExample />
        <ControlledFileUploadExample />
      </div>
    </div>
  );
}

function FileInputExample() {
  const [files, setFiles] = useState<File[]>([]);

  return (
    <ComponentExample title="File Input" value={`${files.length} 个文件`}>
      <FileInput multiple onValueChange={setFiles} value={files}>
        <FileInputDropzone>
          <p className="text-muted-foreground">拖放或粘贴文件</p>
          <FileInputTrigger>选择文件</FileInputTrigger>
        </FileInputDropzone>
        <FileInputList aria-label="已选文件">
          <FileInputItem>
            {({ file }) => (
              <>
                <span className="min-w-0 flex-1 truncate" title={file.name}>
                  {file.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatFileSize(file.size, "zh-CN")}
                </span>
                <FileInputItemRemove aria-label={`移除 ${file.name}`} />
              </>
            )}
          </FileInputItem>
        </FileInputList>
      </FileInput>
    </ComponentExample>
  );
}

function ControlledFileUploadExample() {
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFileItem[]>([]);

  return (
    <ComponentExample
      title="受控对象存储直传（S3 / RustFS）"
      value={`${uploadedFiles.length} 个已落盘文件`}
    >
      <Can
        fallback={
          <p className="text-xs text-muted-foreground">
            当前用户缺少 <code>system:file:upload</code> 权限，无法演示预签名直传。
          </p>
        }
        permission={PERMISSIONS.SYSTEM_FILE_UPLOAD}
      >
        <ControlledFileUploader
          multiple
          onRemoveUploaded={(fileId) =>
            setUploadedFiles((prev) => prev.filter((item) => item.id !== fileId))
          }
          onUploaded={(item) => setUploadedFiles((prev) => [item, ...prev])}
          uploadedFiles={uploadedFiles}
        />
      </Can>
    </ComponentExample>
  );
}

function ComponentExample({
  title,
  value,
  children,
}: {
  title: string;
  value: string | null;
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0" size="sm">
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2">{children}</CardContent>
      <CardFooter className="mt-auto justify-between gap-2 border-t text-xs text-muted-foreground">
        <span className="shrink-0">当前值</span>
        <output aria-label={`${title} 当前值`} className="font-mono break-all text-foreground">
          {value || "未设置"}
        </output>
      </CardFooter>
    </Card>
  );
}
