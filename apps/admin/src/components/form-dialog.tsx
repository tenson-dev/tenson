import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { type UiLabelProps, useUiLabels } from "@workspace/ui/lib/labels";
import { useUiLocale } from "@workspace/ui/lib/locale";
import { cn } from "@workspace/ui/lib/utils";
import type { ReactNode } from "react";

import { useDiscardConfirmDialog, useUnsavedChanges } from "./unsaved-changes";

export interface FormDialogProps extends UiLabelProps<"form"> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  contentClassName?: string;
  pending?: boolean;
  isDirty?: () => boolean;
  submitLabel: string;
  submitPendingLabel?: string;
  submitDisabled?: boolean;
  cancelLabel?: string;
  onSubmit: () => void | Promise<void>;
  children: ReactNode;
}

/**
 * Shared modal form shell encapsulating Dialog chrome, pending close-lock, `<form onSubmit>`,
 * and standard Cancel/Submit footer actions.
 */
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  contentClassName,
  pending = false,
  isDirty = () => false,
  submitLabel,
  submitPendingLabel,
  submitDisabled = false,
  cancelLabel,
  labels,
  locale,
  onSubmit,
  children,
}: FormDialogProps) {
  const currentLocale = useUiLocale(locale);
  const text = useUiLabels("form", { locale: currentLocale, labels });
  const { confirmDiscard, dialog: discardDialog } = useDiscardConfirmDialog({
    locale: currentLocale,
    labels,
  });
  useUnsavedChanges(() => open && isDirty());
  const changeOpen = (nextOpen: boolean) => {
    if (nextOpen) {
      onOpenChange(true);
      return;
    }
    if (pending) return;
    if (!isDirty()) {
      onOpenChange(false);
      return;
    }
    void confirmDiscard().then((confirmed) => {
      if (confirmed) onOpenChange(false);
    });
  };

  return (
    <>
      <Dialog onOpenChange={changeOpen} open={open}>
        <DialogContent
          locale={currentLocale}
          className={cn(
            "flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-lg",
            contentClassName,
          )}
        >
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>

          <form
            className="flex min-h-0 flex-1 flex-col"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (pending || submitDisabled) return;
              void onSubmit();
            }}
          >
            <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 py-0.5">
              {children}
            </div>

            <DialogFooter className="shrink-0 pt-4">
              <Button
                disabled={pending}
                onClick={() => changeOpen(false)}
                size="sm"
                type="button"
                variant="outline"
              >
                {cancelLabel ?? text.cancel}
              </Button>
              <Button disabled={pending || submitDisabled} size="sm" type="submit">
                {pending ? (submitPendingLabel ?? text.saving) : submitLabel}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {discardDialog}
    </>
  );
}
