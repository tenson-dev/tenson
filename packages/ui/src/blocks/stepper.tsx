"use client";

import { Alert02Icon, CheckmarkCircle02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";

import { type UiLabelProps, useUiLabels } from "../lib/labels";
import { useUiLocale } from "../lib/locale";

export type StepperStepStatus = "completed" | "current" | "upcoming" | "error";

export interface StepperStep {
  readonly id: string;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly status?: StepperStepStatus;
  readonly disabled?: boolean;
}

export interface StepperProps extends UiLabelProps<"stepper"> {
  steps: readonly StepperStep[];
  activeStep?: number;
  defaultActiveStep?: number;
  onStepChange?: (index: number) => void;
  orientation?: "horizontal" | "vertical";
  linear?: boolean;
  className?: string;
  "aria-label"?: string;
}

export function Stepper({
  activeStep: controlledStep,
  "aria-label": ariaLabel,
  className,
  defaultActiveStep = 0,
  labels,
  linear = false,
  locale,
  onStepChange,
  orientation = "horizontal",
  steps,
}: StepperProps) {
  const currentLocale = useUiLocale(locale);
  const text = useUiLabels("stepper", { locale: currentLocale, labels });
  const numberFormat = new Intl.NumberFormat(currentLocale);
  const [uncontrolledStep, setUncontrolledStep] = useState(defaultActiveStep);
  const activeStep = controlledStep ?? uncontrolledStep;
  const triggerRefs = useRef(new Map<number, HTMLButtonElement>());

  const isInteractive = Boolean(onStepChange);

  const canSelect = (index: number) => {
    const step = steps[index];
    if (!step || step.disabled) return false;
    if (linear && index > activeStep + 1) return false;
    return true;
  };

  const selectStep = (index: number) => {
    if (!canSelect(index)) return;
    if (controlledStep === undefined) setUncontrolledStep(index);
    onStepChange?.(index);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const isRtl =
      typeof window !== "undefined" &&
      window.getComputedStyle(event.currentTarget).direction === "rtl";
    const nextKey = orientation === "vertical" ? "ArrowDown" : isRtl ? "ArrowLeft" : "ArrowRight";
    const prevKey = orientation === "vertical" ? "ArrowUp" : isRtl ? "ArrowRight" : "ArrowLeft";

    const focusEnabled = (startIndex: number, delta: number) => {
      for (let i = startIndex; i >= 0 && i < steps.length; i += delta) {
        if (canSelect(i)) {
          triggerRefs.current.get(i)?.focus();
          return;
        }
      }
    };

    if (event.key === nextKey) {
      event.preventDefault();
      focusEnabled(index + 1, 1);
    } else if (event.key === prevKey) {
      event.preventDefault();
      focusEnabled(index - 1, -1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusEnabled(0, 1);
    } else if (event.key === "End") {
      event.preventDefault();
      focusEnabled(steps.length - 1, -1);
    }
  };

  return (
    <nav
      aria-label={ariaLabel ?? text.navigation}
      className={cn("w-full", className)}
      data-orientation={orientation}
      data-slot="stepper"
    >
      <ol
        className={cn(
          "flex",
          orientation === "vertical" ? "flex-col gap-3" : "flex-row items-start gap-2",
        )}
      >
        {steps.map((step, index) => {
          const status: StepperStepStatus =
            step.status ??
            (index < activeStep ? "completed" : index === activeStep ? "current" : "upcoming");
          const isLast = index === steps.length - 1;
          const stepNumber = numberFormat.format(index + 1);
          const selectable = isInteractive && canSelect(index);

          const indicator = (
            <span
              aria-hidden="true"
              className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums transition-colors",
                status === "completed" && "border-primary bg-primary text-primary-foreground",
                status === "current" && "border-primary bg-primary/10 text-primary",
                status === "error" && "border-destructive bg-destructive/10 text-destructive",
                status === "upcoming" && "border-border bg-background text-muted-foreground",
              )}
              data-slot="stepper-indicator"
            >
              {status === "completed" ? (
                <HugeiconsIcon className="size-4" icon={CheckmarkCircle02Icon} strokeWidth={2} />
              ) : status === "error" ? (
                <HugeiconsIcon className="size-4" icon={Alert02Icon} strokeWidth={2} />
              ) : (
                stepNumber
              )}
            </span>
          );

          const content = (
            <span className="flex min-w-0 flex-col text-start">
              <span
                className={cn(
                  "text-sm font-medium",
                  status === "upcoming" ? "text-muted-foreground" : "text-foreground",
                  status === "error" && "text-destructive",
                )}
              >
                {step.title}
              </span>
              {step.description ? (
                <span className="text-xs text-muted-foreground">{step.description}</span>
              ) : null}
            </span>
          );

          return (
            <li
              aria-current={status === "current" ? "step" : undefined}
              className={cn(
                "flex min-w-0",
                orientation === "horizontal" ? "flex-1 items-center gap-2" : "items-start gap-3",
              )}
              data-slot="stepper-item"
              data-status={status}
              key={step.id}
            >
              {isInteractive ? (
                <button
                  aria-current={status === "current" ? "step" : undefined}
                  className={cn(
                    "flex items-center gap-2.5 rounded-lg p-1 text-start transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selectable
                      ? "cursor-pointer hover:bg-muted/60"
                      : "cursor-not-allowed opacity-50",
                  )}
                  disabled={!selectable}
                  onClick={() => selectStep(index)}
                  onKeyDown={(event) => handleKeyDown(event, index)}
                  ref={(el) => {
                    if (el) triggerRefs.current.set(index, el);
                    else triggerRefs.current.delete(index);
                  }}
                  type="button"
                >
                  {indicator}
                  {content}
                </button>
              ) : (
                <div className="flex items-center gap-2.5 p-1">
                  {indicator}
                  {content}
                </div>
              )}

              {!isLast && orientation === "horizontal" ? (
                <div
                  aria-hidden="true"
                  className={cn(
                    "h-px flex-1 bg-border transition-colors",
                    status === "completed" && "bg-primary",
                  )}
                  data-slot="stepper-connector"
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
Stepper.displayName = "Stepper";
