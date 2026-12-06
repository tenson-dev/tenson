"use client";

import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  FileInput as UiFileInput,
  FileInputDropzone as UiFileInputDropzone,
  type FileInputDropzoneState,
  FileInputItem as UiFileInputItem,
  FileInputItemRemove as UiFileInputItemRemove,
  type FileInputItemRemoveState,
  type FileInputItemState,
  FileInputList as UiFileInputList,
  type FileInputState,
  FileInputTrigger as UiFileInputTrigger,
} from "@ui-sdk/react/file-input";
import type { ComponentProps } from "react";

import { mergePartClassName } from "../lib/merge-part-class-name";
import { buttonVariants } from "./button";

export type FileInputProps = ComponentProps<typeof UiFileInput>;

export function FileInput({ className, ...props }: FileInputProps) {
  return (
    <UiFileInput
      className={mergePartClassName<FileInputState>("flex min-w-0 flex-col gap-3", className)}
      {...props}
    />
  );
}

export function FileInputTrigger({
  className,
  ...props
}: ComponentProps<typeof UiFileInputTrigger>) {
  return (
    <UiFileInputTrigger
      className={mergePartClassName<FileInputState>(
        buttonVariants({
          variant: "outline",
          size: "sm",
          className:
            "w-fit focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-foreground data-invalid:border-destructive",
        }),
        className,
      )}
      {...props}
    />
  );
}

export function FileInputDropzone({
  className,
  ...props
}: ComponentProps<typeof UiFileInputDropzone>) {
  return (
    <UiFileInputDropzone
      className={mergePartClassName<FileInputDropzoneState>(
        "flex min-w-0 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-muted-foreground bg-muted/30 p-4 text-center text-sm transition-colors motion-reduce:transition-none data-disabled:cursor-not-allowed data-disabled:opacity-50 data-drag-accept:border-primary data-drag-accept:bg-accent data-drag-reject:border-destructive data-drag-reject:bg-destructive/10",
        className,
      )}
      {...props}
    />
  );
}

export function FileInputList({ className, ...props }: ComponentProps<typeof UiFileInputList>) {
  return (
    <UiFileInputList
      className={mergePartClassName<FileInputState>("grid min-w-0 gap-2 empty:hidden", className)}
      {...props}
    />
  );
}

export function FileInputItem({ className, ...props }: ComponentProps<typeof UiFileInputItem>) {
  return (
    <UiFileInputItem
      className={mergePartClassName<FileInputItemState>(
        "flex min-w-0 items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function FileInputItemRemove({
  children = <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />,
  className,
  ...props
}: ComponentProps<typeof UiFileInputItemRemove>) {
  return (
    <UiFileInputItemRemove
      className={mergePartClassName<FileInputItemRemoveState>(
        buttonVariants({
          size: "icon-sm",
          variant: "ghost",
          className:
            "ms-auto rounded-md focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-foreground",
        }),
        className,
      )}
      {...props}
    >
      {children}
    </UiFileInputItemRemove>
  );
}

export { createFileInputController, formatFileSize, relativePath } from "@ui-sdk/react/file-input";
export type {
  FileInputApi,
  FileInputChange,
  FileInputChangeOptions,
  FileInputController,
  FileInputDropzoneProps,
  FileInputDropzoneState,
  FileInputDropzoneTarget,
  FileInputItemProps,
  FileInputItemRemoveState,
  FileInputItemState,
  FileInputOptions,
  FileInputPasteTarget,
  FileInputPrimitive,
  FileInputState,
  FileInputTriggerProps,
  FileInputValueChangeDetails,
  FileInputValueChangeReason,
  FileLike,
  FileRejection,
  FileRejectionReason,
  FileRules,
} from "@ui-sdk/react/file-input";
