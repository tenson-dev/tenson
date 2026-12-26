import { useSelector } from "@tanstack/react-form";
import { Button } from "@tenson/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { useUiLabels } from "@tenson/ui/lib/labels";
import { cn } from "@tenson/ui/lib/utils";
import { type ComponentProps, type ReactNode, useEffect, useRef } from "react";

import { FormDialog, type FormDialogProps } from "../form-dialog";
import { useDiscardConfirmDialog, useUnsavedChanges } from "../unsaved-changes";
import { useFormContext } from "./context";

export function BoundForm({
  blocked,
  protectUnsaved = false,
  ...props
}: Omit<ComponentProps<"form">, "onSubmit" | "noValidate"> & {
  blocked?: boolean;
  protectUnsaved?: boolean;
}) {
  const form = useFormContext();
  // 提交成功后可能在 React 重新渲染前重置表单并跳转。
  useUnsavedChanges(() => protectUnsaved && !form.state.isDefaultValue);
  return (
    <form
      {...props}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked && !form.state.isSubmitting) void form.handleSubmit();
      }}
    />
  );
}

export function BoundDialog(props: Omit<FormDialogProps, "onSubmit" | "pending" | "isDirty">) {
  const form = useFormContext();
  const pending = useSelector(form.store, (state) => state.isSubmitting);
  return (
    <FormDialog
      {...props}
      isDirty={() => !form.state.isDefaultValue}
      onSubmit={() => {
        if (!form.state.isSubmitting) return form.handleSubmit();
      }}
      pending={pending}
    />
  );
}

export function BoundSheet({
  contentClassName,
  title,
  onClose,
  submitLabel,
  submitPendingLabel,
  submitDisabled,
  footerAction,
  footerNote,
  children,
}: Pick<
  FormDialogProps,
  "title" | "submitLabel" | "submitPendingLabel" | "children" | "contentClassName"
> & {
  onClose: () => void;
  footerAction?: ReactNode;
  footerNote?: ReactNode;
  submitDisabled?: boolean;
}) {
  const form = useFormContext();
  const pending = useSelector(form.store, (state) => state.isSubmitting);
  const attempts = useSelector(form.store, (state) => state.submissionAttempts);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 密码框等复合控件的容器也带错误标记。聚焦实际控件，才能把视口外的错误带回侧栏。
    if (attempts && !pending) {
      body.current
        ?.querySelector<HTMLElement>(
          ':is(input, textarea, select, button, [tabindex])[aria-invalid="true"]:not(:disabled)',
        )
        ?.focus();
    }
  }, [attempts, pending]);
  const text = useUiLabels("form", {});
  const { confirmDiscard, dialog } = useDiscardConfirmDialog();
  async function requestClose() {
    if (form.state.isSubmitting) return;
    if (form.state.isDefaultValue || (await confirmDiscard())) onClose();
  }
  return (
    <>
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open) void requestClose();
        }}
      >
        <SheetContent
          side="right"
          className={cn("data-[side=right]:w-full data-[side=right]:sm:max-w-xl", contentClassName)}
        >
          <SheetHeader>
            <SheetTitle>{title}</SheetTitle>
          </SheetHeader>
          <BoundForm
            blocked={submitDisabled}
            protectUnsaved
            className="flex min-h-0 flex-1 flex-col"
          >
            <SheetBody ref={body} className="space-y-5 px-4 sm:px-6">
              {children}
            </SheetBody>
            <SheetFooter className="px-4 sm:px-6">
              {footerNote}
              <div className="flex flex-wrap items-center justify-end gap-2">
                {footerAction}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={requestClose}
                >
                  {text.cancel}
                </Button>
                <Button type="submit" size="sm" disabled={pending || submitDisabled}>
                  {pending ? (submitPendingLabel ?? text.saving) : submitLabel}
                </Button>
              </div>
            </SheetFooter>
          </BoundForm>
        </SheetContent>
      </Sheet>
      {dialog}
    </>
  );
}
