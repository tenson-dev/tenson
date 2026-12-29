import { ConfirmDialog, type ConfirmDialogProps } from "@tenson/ui/blocks/confirm-dialog";
import { useUiLocale } from "@tenson/ui/lib/locale";

import type { ConfirmActionExecutor, UseConfirmActionResult } from "../../lib/hooks/confirm-action";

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
  agentConfirm?: ConfirmDialogProps["agentConfirm"];
  labels?: ConfirmDialogProps["labels"];
  variant?: TargetOrStatic<TTarget, "default" | "destructive">;
  onConfirm: ConfirmActionExecutor<TTarget>;
}

/**
 * Renders `@tenson/ui`'s `<ConfirmDialog>` bound to `useConfirmAction`, enforcing pending
 * close-lock and close-on-2xx-only retry safety uniformly across all admin mutation confirmations.
 */
export function ConfirmActionDialog<TTarget>({
  controller,
  title,
  description,
  confirmText,
  cancelText,
  labels,
  agentConfirm,
  variant = "destructive",
  onConfirm,
}: ConfirmActionDialogProps<TTarget>) {
  const locale = useUiLocale();
  return (
    <ConfirmDialog
      agentConfirm={agentConfirm}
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
