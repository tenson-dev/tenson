"use client";

import { ArrowLeft01Icon, ArrowRight01Icon, Download04Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@workspace/ui/components/button";
import { Dialog, DialogContent, DialogTitle } from "@workspace/ui/components/dialog";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { type UiLabelProps, useUiLabels } from "@workspace/ui/lib/labels";
import { lazy, Suspense, useEffect, useState } from "react";

import { PreviewButton } from "./file-preview/controls";
import { FileTypeIcon } from "./file-type-icon";

const ImagePreview = lazy(() => import("./file-preview/image"));
const PdfPreview = lazy(() => import("./file-preview/pdf"));
const CsvPreview = lazy(() => import("./file-preview/csv"));

export interface FilePreviewProps extends UiLabelProps<"filePreview"> {
  kind: "image" | "pdf" | "text" | "csv";
  name: string;
  size: string;
  content?: Blob;
  failed?: boolean;
  onRetry: () => void;
  onClose: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onDownload?: () => void;
  downloading?: boolean;
}

export function FilePreview(props: FilePreviewProps) {
  const { name, size, locale, onPrevious, onNext, onDownload, downloading, onClose } = props;
  const labels = useUiLabels("filePreview", props);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        locale={locale}
        className="flex h-dvh max-h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:max-w-none"
        initialFocus="content"
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.altKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.target instanceof HTMLInputElement
          )
            return;
          const move =
            event.key === "ArrowLeft"
              ? onPrevious
              : event.key === "ArrowRight"
                ? onNext
                : undefined;
          if (move) {
            event.preventDefault();
            move();
          }
        }}
      >
        <header className="flex h-16 shrink-0 items-center gap-2 border-b bg-background pr-14 pl-4 sm:gap-3 sm:pl-6">
          <FileTypeIcon fileName={name} size={32} />
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-sm" title={name}>
              {name}
            </DialogTitle>
            <p className="text-xs text-muted-foreground">{size}</p>
          </div>
          {(onPrevious || onNext) && (
            <div className="flex gap-1">
              <PreviewButton label={labels.previous} icon={ArrowLeft01Icon} onClick={onPrevious} />
              <PreviewButton label={labels.next} icon={ArrowRight01Icon} onClick={onNext} />
            </div>
          )}
          {onDownload && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="max-sm:size-8 max-sm:px-0"
              aria-label={labels.download}
              disabled={downloading}
              onClick={onDownload}
            >
              <HugeiconsIcon icon={Download04Icon} aria-hidden="true" />
              <span className="hidden sm:inline">{labels.download}</span>
            </Button>
          )}
        </header>
        <div className="relative flex min-h-0 flex-1 flex-col bg-muted/60">
          <Suspense fallback={<output className="m-auto">{labels.loading}</output>}>
            <PreviewBody {...props} />
          </Suspense>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PreviewBody(props: FilePreviewProps) {
  const { content, kind, name, failed, onRetry } = props;
  const labels = useUiLabels("filePreview", props);
  const [failedContent, setFailedContent] = useState<Blob>();
  if (failed || (content && failedContent === content)) {
    return (
      <div role="alert" className="m-auto flex flex-col items-center gap-3">
        {labels.error}
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          {labels.retry}
        </Button>
      </div>
    );
  }
  if (!content) return <output className="m-auto">{labels.loading}</output>;
  const view = { content, labels, onError: () => setFailedContent(content) };
  switch (kind) {
    case "image":
      return <ImagePreview {...view} name={name} />;
    case "pdf":
      return <PdfPreview {...view} />;
    case "csv":
      return <CsvPreview {...view} />;
    case "text":
      return <TextPreview content={content} />;
  }
}

function TextPreview({ content }: { content: Blob }) {
  const [value, setValue] = useState("");
  useEffect(() => {
    let current = true;
    void content.text().then((text) => {
      if (current) setValue(text);
    });
    return () => {
      current = false;
    };
  }, [content]);
  return (
    <ScrollArea className="min-h-0 flex-1">
      <pre className="mx-auto min-h-full max-w-5xl bg-background p-5 text-sm leading-6 wrap-anywhere whitespace-pre-wrap sm:p-10">
        {value}
      </pre>
    </ScrollArea>
  );
}
