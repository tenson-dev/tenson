import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { PERMISSIONS } from "@workspace/shared";
import {
  CascadeSelect,
  CascadeSelectColumns,
  CascadeSelectContent,
  CascadeSelectInput,
  CascadeSelectNav,
  CascadeSelectPanel,
  CascadeSelectStatus,
  CascadeSelectTrigger,
  CascadeSelectValue,
  type CascadeSelectNode,
} from "@workspace/ui/blocks/cascade-select";
import { DateTimePicker } from "@workspace/ui/blocks/datetime-picker";
import { PhoneInput } from "@workspace/ui/blocks/phone-input";
import { buttonVariants } from "@workspace/ui/components/button";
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
import { type ReactNode, useMemo, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Can } from "../../components/can";
import {
  ControlledFileUploader,
  type UploadedFileItem,
} from "../../components/controlled-file-uploader";
import { getAdminDocumentTitle } from "../../i18n/document-title";
import { isDemoModulesEnabled } from "../../lib/demo-modules";

export const Route = createFileRoute("/_dashboard/components")({
  beforeLoad: () => {
    if (!isDemoModulesEnabled()) {
      throw notFound();
    }
  },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "showcase.title") }],
  }),
  component: ComponentShowcase,
});

type ViewMode = "list" | "grid" | "board";

function ComponentShowcase() {
  const t = useTranslations("showcase");
  const [viewMode, setViewMode] = useState<ViewMode | null>("list");
  const [time, setTime] = useState<string | null>("09:30:15");
  const [dateTime, setDateTime] = useState("2026-12-06T14:30:15");
  const [phone, setPhone] = useState<string | null>(null);

  return (
    <div className="mx-auto flex w-full flex-col gap-6 py-6 lg:py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
        <Can
          permission={[PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE]}
          mode="ANY"
        >
          <Link className={buttonVariants({ variant: "outline" })} to="/examples/attachments">
            {t("attachmentExample.title")}
          </Link>
        </Can>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ComponentExample title={t("segmented")} value={viewMode ? t(viewMode) : null}>
          <FieldTitle id="showcase-view-label">{t("viewMode")}</FieldTitle>
          <SegmentedControl<ViewMode>
            aria-labelledby="showcase-view-label"
            className="w-fit"
            onValueChange={setViewMode}
            value={viewMode}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="list">{t("list")}</SegmentedControlItem>
            <SegmentedControlItem value="grid">{t("grid")}</SegmentedControlItem>
            <SegmentedControlItem value="board">{t("board")}</SegmentedControlItem>
          </SegmentedControl>
        </ComponentExample>

        <ComponentExample title={t("timeInput")} value={time}>
          <FieldTitle id="showcase-time-label">{t("startTime")}</FieldTitle>
          <TimeInput
            aria-labelledby="showcase-time-label"
            className="w-fit"
            granularity="second"
            hourCycle={24}
            onValueChange={setTime}
            value={time}
          />
        </ComponentExample>

        <ComponentExample title={t("dateTimePicker")} value={dateTime}>
          <FieldLabel htmlFor="showcase-datetime">{t("scheduledTime")}</FieldLabel>
          <DateTimePicker
            className="max-w-xs"
            id="showcase-datetime"
            onValueChange={setDateTime}
            showSeconds
            value={dateTime}
          />
        </ComponentExample>

        <ComponentExample title={t("phoneInput")} value={phone}>
          <FieldLabel htmlFor="showcase-phone">{t("phone")}</FieldLabel>
          <PhoneInput
            className="max-w-xs"
            defaultCountry="CN"
            id="showcase-phone"
            onValueChange={setPhone}
            placeholder={t("phonePlaceholder")}
            showFlags
            value={phone}
          />
        </ComponentExample>

        <CascadeSelectExample />
        <FileInputExample />
        <ControlledFileUploadExample />
      </div>
    </div>
  );
}

function CascadeSelectExample() {
  const t = useTranslations("showcase");
  const [region, setRegion] = useState("");
  const regions = useMemo<CascadeSelectNode[]>(
    () => [
      {
        value: "asia",
        label: t("regions.asia"),
        children: [
          {
            value: "china",
            label: t("regions.china"),
            children: [
              { value: "shanghai", label: t("regions.shanghai") },
              { value: "hangzhou", label: t("regions.hangzhou") },
            ],
          },
          {
            value: "japan",
            label: t("regions.japan"),
            children: [
              { value: "tokyo", label: t("regions.tokyo") },
              { value: "osaka", label: t("regions.osaka") },
            ],
          },
        ],
      },
      {
        value: "europe",
        label: t("regions.europe"),
        children: [
          {
            value: "germany",
            label: t("regions.germany"),
            children: [{ value: "berlin", label: t("regions.berlin") }],
          },
        ],
      },
    ],
    [t],
  );

  return (
    <ComponentExample title={t("cascadeSelect")} value={region || null}>
      <FieldLabel htmlFor="showcase-region">{t("region")}</FieldLabel>
      <CascadeSelect
        id="showcase-region"
        items={regions}
        mode="columns"
        onValueChange={setRegion}
        searchScope="global"
        value={region}
      >
        <CascadeSelectTrigger className="w-full max-w-xs">
          <CascadeSelectValue placeholder={t("regionPlaceholder")} />
        </CascadeSelectTrigger>
        <CascadeSelectContent>
          <CascadeSelectPanel>
            <CascadeSelectNav>
              <CascadeSelectInput />
            </CascadeSelectNav>
            <CascadeSelectColumns columnWidth={160} />
            <CascadeSelectStatus />
          </CascadeSelectPanel>
        </CascadeSelectContent>
      </CascadeSelect>
    </ComponentExample>
  );
}

function FileInputExample() {
  const t = useTranslations("showcase");
  const locale = useLocale();
  const [files, setFiles] = useState<File[]>([]);

  return (
    <ComponentExample title={t("fileInput")} value={t("fileCount", { count: files.length })}>
      <FileInput multiple onValueChange={setFiles} value={files}>
        <FileInputDropzone>
          <p className="text-muted-foreground">{t("dropPaste")}</p>
          <FileInputTrigger>{t("chooseFiles")}</FileInputTrigger>
        </FileInputDropzone>
        <FileInputList aria-label={t("selectedFiles")}>
          <FileInputItem>
            {({ file }) => (
              <>
                <span className="min-w-0 flex-1 truncate" title={file.name}>
                  {file.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatFileSize(file.size, locale)}
                </span>
                <FileInputItemRemove aria-label={t("removeFile", { name: file.name })} />
              </>
            )}
          </FileInputItem>
        </FileInputList>
      </FileInput>
    </ComponentExample>
  );
}

function ControlledFileUploadExample() {
  const t = useTranslations("showcase");
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFileItem[]>([]);

  return (
    <ComponentExample
      title={t("uploadTitle")}
      value={t("uploadedCount", { count: uploadedFiles.length })}
    >
      <Can
        fallback={<p className="text-xs text-muted-foreground">{t("cannotUpload")}</p>}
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
  const t = useTranslations("showcase");
  return (
    <Card className="min-w-0" size="sm">
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2">{children}</CardContent>
      <CardFooter className="mt-auto justify-between gap-2 border-t text-xs text-muted-foreground">
        <span className="shrink-0">{t("currentValue")}</span>
        <output
          aria-label={t("valueFor", { title })}
          className="font-mono break-all text-foreground"
        >
          {value || t("notSet")}
        </output>
      </CardFooter>
    </Card>
  );
}
