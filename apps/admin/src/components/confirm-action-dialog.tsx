import { ConfirmDialog, type ConfirmDialogProps } from "@workspace/ui/blocks/confirm-dialog";
import { useUiLocale } from "@workspace/ui/lib/locale";

import type { ConfirmActionExecutor, UseConfirmActionResult } from "../lib/confirm-action";

type TargetOrStatic<TTarget, TValue> = TValue | ((target: TTarget) => TValue);

function resolveValue<TTarget, TValue>(
  spec: TargetOrStatic<TTarget, TValue> | undefined,
  target: TTarget | null,
): TValue | undefined {
  if (spec === undefined) return undefined;
  if (typeof spec === "function") {
    return target !== null ? (spec as (t: TTarget) => TValue)(target) : undefined;
  }
  return spec;
}

export interface ConfirmActionDialogProps<TTarget> {
  controller: UseConfirmActionResult<TTarget>;
  title: TargetOrStatic<TTarget, string>;
  description?: TargetOrStatic<TTarget, string>;
  confirmText?: TargetOrStatic<TTarget, string>;
  cancelText?: string;
  labels?: ConfirmDialogProps["labels"];
  variant?: TargetOrStatic<TTarget, "default" | "destructive">;
  onConfirm: ConfirmActionExecutor<TTarget>;
}

/**
 * Renders `@workspace/ui`'s `<ConfirmDialog>` bound to `useConfirmAction`, enforcing pending
 * close-lock and close-on-2xx-only retry safety uniformly across all admin mutation confirmations.
 */
export function ConfirmActionDialog<TTarget>({
  controller,
  title,
  description,
  confirmText,
  cancelText,
  labels,
  variant = "destructive",
  onConfirm,
}: ConfirmActionDialogProps<TTarget>) {
  const locale = useUiLocale();
  return (
    <ConfirmDialog
      cancelText={cancelText}
      confirmText={resolveValue(confirmText, controller.target)}
      description={resolveValue(description, controller.target)}
      labels={labels}
      loading={controller.pending}
      locale={locale}
      onConfirm={() => {
        void controller.confirm(onConfirm);
      }}
      onOpenChange={controller.setOpen}
      open={controller.open}
      title={resolveValue(title, controller.target) ?? ""}
      variant={resolveValue(variant, controller.target)}
    />
  );
}
