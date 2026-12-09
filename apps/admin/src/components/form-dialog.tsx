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
      <DialogContent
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
