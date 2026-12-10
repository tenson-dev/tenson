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

export interface FormDialogProps extends UiLabelProps<"form"> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  contentClassName?: string;
  pending?: boolean;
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
  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen && pending) return;
        onOpenChange(nextOpen);
      }}
      open={open}
    >
      <DialogContent
        locale={currentLocale}
        className={cn("flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-lg", contentClassName)}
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
              onClick={() => onOpenChange(false)}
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
  );
}
