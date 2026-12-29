import { Button } from "@tenson/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tenson/ui/components/dialog";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { type UiLabelProps, useUiLabels } from "@tenson/ui/lib/labels";
import { useUiLocale } from "@tenson/ui/lib/locale";
import { cn } from "@tenson/ui/lib/utils";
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
  agentConfirm?: string;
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
  agentConfirm,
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
          className={cn("flex max-h-dvh flex-col sm:max-w-lg", contentClassName)}
        >
          <DialogHeader className="pr-8">
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>

          <form
            className="grid min-h-0 min-w-0 gap-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (pending || submitDisabled) return;
              void onSubmit();
            }}
          >
            <ScrollArea
              className="-my-1 -ms-1 -me-4 min-h-0 min-w-0"
              viewportRender={
                <div className="min-w-0 space-y-4 overflow-x-hidden! py-1 ps-1 pe-4" />
              }
            >
              {children}
            </ScrollArea>

            <DialogFooter>
              <Button
                disabled={pending}
                onClick={() => changeOpen(false)}
                size="sm"
                type="button"
                variant="outline"
              >
                {cancelLabel ?? text.cancel}
              </Button>
              <Button
                data-agent-confirm={agentConfirm}
                disabled={pending || submitDisabled}
                size="sm"
                type="submit"
              >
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
