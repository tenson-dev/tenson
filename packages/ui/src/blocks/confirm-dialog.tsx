"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/alert-dialog";
import { ScrollArea } from "../components/scroll-area";
import { type UiLabelProps, useUiLabels } from "../lib/labels";

export interface ConfirmDialogProps extends UiLabelProps<"confirm"> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  confirmText?: string;
  agentConfirm?: string | boolean;
  cancelText?: string;
  variant?: "default" | "destructive";
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
}

/**
 * Declarative, accessible confirmation dialog built on `@tenson/ui` AlertDialog,
 * replacing blocking `window.confirm` prompts across destructive admin actions.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmText,
  agentConfirm = true,
  cancelText,
  locale,
  labels,
  variant = "default",
  loading = false,
  onConfirm,
}: ConfirmDialogProps) {
  const text = useUiLabels("confirm", { locale, labels });
  return (
    <AlertDialog
      pendingAnnouncement={text.pending}
      onOpenChange={(nextOpen) => {
        if (!loading) {
          onOpenChange(nextOpen);
        }
      }}
      open={open}
    >
      <AlertDialogContent className="flex max-h-dvh flex-col">
        <AlertDialogHeader className="min-h-0">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description ? (
            <ScrollArea className="min-h-0 w-full self-stretch">
              <AlertDialogDescription className="whitespace-pre-line">
                {description}
              </AlertDialogDescription>
            </ScrollArea>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={loading}>{cancelText ?? text.cancel}</AlertDialogCancel>
          <AlertDialogAction
            data-agent-confirm={
              agentConfirm === true
                ? (description ?? title)
                : agentConfirm === false
                  ? undefined
                  : agentConfirm
            }
            disabled={loading}
            onClick={() => {
              void onConfirm();
            }}
            variant={variant}
          >
            {loading ? text.pending : (confirmText ?? text.confirm)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
