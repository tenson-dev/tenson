import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { cn } from "@workspace/ui/lib/utils";
import type { ReactNode } from "react";

export interface FormDialogProps {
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
  submitPendingLabel = "保存中...",
  submitDisabled = false,
  cancelLabel = "取消",
  onSubmit,
  children,
}: FormDialogProps) {
  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen && pending) return;
        onOpenChange(nextOpen);
      }}
      open={open}
    >
      <DialogContent className={cn("sm:max-w-lg", contentClassName)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>

        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (pending || submitDisabled) return;
            void onSubmit();
          }}
        >
          {children}

          <DialogFooter className="pt-2">
            <Button
              disabled={pending}
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              {cancelLabel}
            </Button>
            <Button disabled={pending || submitDisabled} size="sm" type="submit">
              {pending ? submitPendingLabel : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
