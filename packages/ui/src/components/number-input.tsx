"use client";

import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  MinusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  NumberInput as UiNumberInput,
  NumberInputControl as UiNumberInputControl,
  NumberInputDecrement as UiNumberInputDecrement,
  NumberInputGroup as UiNumberInputGroup,
  NumberInputIncrement as UiNumberInputIncrement,
  NumberInputScrubArea as UiNumberInputScrubArea,
  NumberInputScrubAreaCursor as UiNumberInputScrubAreaCursor,
} from "@ui-sdk/react/number-input";
import type { NumberInputButtonState, NumberInputState } from "@ui-sdk/react/number-input";
import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import type { ComponentProps, ReactNode } from "react";

import { type UiLabelProps, useUiLabels } from "../lib/labels";
import { UiLocaleProvider, useUiLocale } from "../lib/locale";
import { mergePartClassName } from "../lib/merge-part-class-name";

const numberInputButtonBase = [
  "font-sans text-muted-foreground hover:text-foreground inline-flex min-h-8 min-w-9 shrink-0 cursor-pointer items-center justify-center bg-transparent px-2 text-sm font-medium no-underline select-none",
  "ease-out transition-colors duration-150 motion-reduce:transition-none",
  "not-data-disabled:not-disabled:hover:bg-muted not-data-disabled:not-disabled:active:bg-accent data-open:not-data-disabled:not-disabled:bg-muted",
  "focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-inset",
  "data-disabled:cursor-not-allowed data-disabled:opacity-50 disabled:cursor-not-allowed disabled:opacity-50",
].join(" ");

export const numberInputGroupVariants = cva(
  [
    "inline-flex w-full max-w-full items-stretch overflow-hidden font-sans text-foreground tabular-nums",
    "transition-[color,background-color,border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none",
    "focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30",
    "has-[[aria-invalid=true],[data-invalid]]:border-destructive has-[[aria-invalid=true],[data-invalid]]:focus-within:border-destructive has-[[aria-invalid=true],[data-invalid]]:focus-within:ring-destructive/20 data-invalid:border-destructive",
    "data-disabled:cursor-not-allowed data-disabled:opacity-50",
    "data-readonly:bg-muted",
  ],
  {
    variants: {
      variant: {
        default: "border border-input bg-background shadow-xs",
        filled: "border border-transparent bg-input/50 focus-within:bg-background",
      },
      size: {
        sm: "h-8 rounded-md text-xs",
        md: "h-9 rounded-lg text-sm",
        lg: "h-10 rounded-lg text-sm",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  },
);

export const numberInputVariants = cva(
  [
    "block w-full max-w-full min-w-0 font-sans text-sm text-foreground",
    "[&_[data-slot=number-input-group]]:inline-flex [&_[data-slot=number-input-group]]:w-full [&_[data-slot=number-input-group]]:max-w-full [&_[data-slot=number-input-group]]:items-stretch [&_[data-slot=number-input-group]]:overflow-hidden [&_[data-slot=number-input-group]]:font-sans [&_[data-slot=number-input-group]]:text-foreground [&_[data-slot=number-input-group]]:tabular-nums",
    "[&_[data-slot=number-input-group]]:focus-within:border-ring [&_[data-slot=number-input-group]]:focus-within:ring-2 [&_[data-slot=number-input-group]]:focus-within:ring-ring/30",
    "[&_[data-slot=number-input-group]]:has-[[aria-invalid=true],[data-invalid]]:border-destructive [&_[data-slot=number-input-group]]:data-invalid:border-destructive [&_[data-slot=number-input-group]]:data-disabled:opacity-50",
    "[&_[data-slot=number-input-control]]:w-full [&_[data-slot=number-input-control]]:min-w-0 [&_[data-slot=number-input-control]]:flex-1 [&_[data-slot=number-input-control]]:bg-transparent [&_[data-slot=number-input-control]]:px-2.5 [&_[data-slot=number-input-control]]:outline-none [&_[data-slot=number-input-control]]:placeholder:text-muted-foreground",
    "[&_[data-slot=number-input-decrement]]:empty:before:content-['−'] [&_[data-slot=number-input-increment]]:empty:before:content-['+']",
  ],
  {
    variants: {
      variant: {
        default:
          "[&_[data-slot=number-input-group]]:border [&_[data-slot=number-input-group]]:border-input [&_[data-slot=number-input-group]]:bg-background [&_[data-slot=number-input-group]]:shadow-xs",
        filled:
          "[&_[data-slot=number-input-group]]:border [&_[data-slot=number-input-group]]:border-transparent [&_[data-slot=number-input-group]]:bg-muted [&_[data-slot=number-input-group]]:focus-within:bg-background",
      },
      size: {
        sm: [
          "[&_[data-slot=number-input-group]]:h-8 [&_[data-slot=number-input-group]]:rounded-md [&_[data-slot=number-input-group]]:text-xs",
          "[&_[data-slot=number-input-control]]:px-2 [&_[data-slot=number-input-control]]:text-xs",
          "[&_[data-slot=number-input-group]>[data-slot=number-input-decrement]]:min-w-8 [&_[data-slot=number-input-group]>[data-slot=number-input-increment]]:min-w-8",
        ],
        md: [
          "[&_[data-slot=number-input-group]]:h-9 [&_[data-slot=number-input-group]]:rounded-lg [&_[data-slot=number-input-group]]:text-sm",
          "[&_[data-slot=number-input-control]]:text-sm",
        ],
        lg: [
          "[&_[data-slot=number-input-group]]:h-10 [&_[data-slot=number-input-group]]:rounded-lg [&_[data-slot=number-input-group]]:text-sm",
          "[&_[data-slot=number-input-control]]:px-3 [&_[data-slot=number-input-control]]:text-sm",
          "[&_[data-slot=number-input-group]>[data-slot=number-input-decrement]]:min-w-10 [&_[data-slot=number-input-group]>[data-slot=number-input-increment]]:min-w-10",
        ],
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  },
);

type UiNumberInputProps = ComponentProps<typeof UiNumberInput>;
type UiNumberInputControlProps = ComponentProps<typeof UiNumberInputControl>;
type UiNumberInputDecrementProps = ComponentProps<typeof UiNumberInputDecrement>;
type UiNumberInputGroupProps = ComponentProps<typeof UiNumberInputGroup>;
type UiNumberInputIncrementProps = ComponentProps<typeof UiNumberInputIncrement>;
type UiNumberInputScrubAreaProps = ComponentProps<typeof UiNumberInputScrubArea>;
type UiNumberInputScrubAreaCursorProps = ComponentProps<typeof UiNumberInputScrubAreaCursor>;
type NumberInputVariantProps = VariantProps<typeof numberInputVariants>;
type NumberInputGroupVariantProps = VariantProps<typeof numberInputGroupVariants>;

export type NumberInputControlsLayout = "sides" | "stacked" | "none";

export interface NumberInputOwnProps extends UiLabelProps<"numberInput"> {
  /**
   * Visual style variant of the number input container.
   * @default "default"
   */
  variant?: NumberInputVariantProps["variant"];
  /**
   * Size variant of the number input.
   * @default "md"
   */
  size?: NumberInputVariantProps["size"];
  /**
   * Stepper button layout used when `children` is omitted: `"sides"` (`-` / `+` flanking buttons), `"stacked"` (compact up/down stepper on the trailing edge), or `"none"` (keyboard/input only).
   * @default "sides"
   */
  controls?: NumberInputControlsLayout;
  /** Associates an external label with the built-in native input. */
  inputId?: string;
  /**
   * Placeholder text passed to the built-in `NumberInputControl` when `children` is omitted.
   */
  placeholder?: string;
  /**
   * Leading prefix content (such as an icon or currency symbol) rendered inside the built-in group when `children` is omitted.
   */
  prefix?: ReactNode;
  /**
   * Trailing suffix content (such as a unit like `px` or `%`) rendered inside the built-in group when `children` is omitted.
   */
  suffix?: ReactNode;
  /**
   * Accessible label for the built-in decrement button when `children` is omitted.
   */
  decrementLabel?: string;
  /**
   * Accessible label for the built-in increment button when `children` is omitted.
   */
  incrementLabel?: string;
  /**
   * Controlled numeric value (`null` represents an empty field).
   */
  value?: UiNumberInputProps["value"];
  /**
   * Initial numeric value when uncontrolled.
   */
  defaultValue?: UiNumberInputProps["defaultValue"];
  /**
   * Callback fired whenever the numeric value changes.
   */
  onValueChange?: UiNumberInputProps["onValueChange"];
  /**
   * Callback fired when a value is committed (on blur, Enter, or stepper release).
   */
  onValueCommit?: UiNumberInputProps["onValueCommit"];
  /**
   * Minimum allowed value.
   */
  min?: UiNumberInputProps["min"];
  /**
   * Maximum allowed value.
   */
  max?: UiNumberInputProps["max"];
  /**
   * Step increment for buttons and arrow keys.
   * @default 1
   */
  step?: UiNumberInputProps["step"];
  /**
   * `Intl.NumberFormatOptions` used to format the displayed value (for example, currency or percent).
   */
  format?: UiNumberInputProps["format"];
  /**
   * BCP 47 locale used for number parsing and formatting.
   */
  locale?: UiNumberInputProps["locale"];
  /**
   * Disables the input and stepper buttons.
   * @default false
   */
  disabled?: UiNumberInputProps["disabled"];
  /**
   * Makes the numeric value read-only while remaining focusable.
   * @default false
   */
  readOnly?: UiNumberInputProps["readOnly"];
  /**
   * Marks the field as required for form validation.
   * @default false
   */
  required?: UiNumberInputProps["required"];
  /**
   * Form field name used for submitting the raw numeric value.
   */
  name?: UiNumberInputProps["name"];
  /**
   * Custom class name, as a string or a function of `NumberInputState`.
   */
  className?: UiNumberInputProps["className"];
}

/** Empty fields evaluate to `null`; values are clamped and formatted to step and range on commit. Omit `children` for a zero-boilerplate numeric input, or pass custom parts (`NumberInputGroup`, `NumberInputControl`, etc.) for full composition. */
export type NumberInputProps = Omit<UiNumberInputProps, keyof NumberInputOwnProps> &
  NumberInputOwnProps;

const addonClassName =
  "text-muted-foreground inline-flex shrink-0 items-center px-2.5 text-xs font-medium select-none [&_svg]:size-3.5 [&_svg]:shrink-0";

export const NumberInput = ({
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "aria-labelledby": ariaLabelledBy,
  children,
  className,
  controls = "sides",
  decrementLabel,
  incrementLabel,
  locale,
  labels,
  inputId,
  placeholder,
  prefix,
  size,
  suffix,
  variant,
  ...props
}: NumberInputProps) => {
  const currentLocale = useUiLocale(locale);
  const text = useUiLabels("numberInput", { locale: currentLocale, labels });
  const prefixNode =
    prefix !== undefined && prefix !== null ? (
      <span className={addonClassName} data-slot="number-input-prefix">
        {prefix}
      </span>
    ) : null;

  const suffixNode =
    suffix !== undefined && suffix !== null ? (
      <span className={addonClassName} data-slot="number-input-suffix">
        {suffix}
      </span>
    ) : null;

  const isSides = controls === "sides";
  const isStacked = controls === "stacked";

  const stepperRender = inputId
    ? (buttonProps: React.ComponentPropsWithoutRef<"button">) => (
        <button {...buttonProps} aria-controls={inputId} />
      )
    : undefined;

  return (
    <UiLocaleProvider locale={currentLocale}>
      <UiNumberInput
        locale={currentLocale}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-labelledby={ariaLabelledBy}
        className={mergePartClassName<NumberInputState>(
          numberInputVariants({ size, variant }),
          className,
        )}
        {...props}
      >
        {children ?? (
          <NumberInputGroup size={size} variant={variant}>
            {isSides ? (
              <NumberInputDecrement
                aria-label={decrementLabel ?? text.decrement}
                render={stepperRender}
              />
            ) : null}
            {prefixNode}
            <NumberInputControl
              aria-describedby={ariaDescribedBy}
              aria-invalid={ariaInvalid}
              aria-labelledby={ariaLabelledBy}
              className={isSides ? "text-center" : "text-start"}
              id={inputId}
              placeholder={placeholder}
            />
            {suffixNode}
            {isSides ? (
              <NumberInputIncrement
                aria-label={incrementLabel ?? text.increment}
                render={stepperRender}
              />
            ) : null}
            {isStacked ? (
              <div
                className="flex w-7 shrink-0 flex-col border-s border-border"
                data-slot="number-input-stepper"
              >
                <NumberInputIncrement
                  aria-label={incrementLabel ?? text.increment}
                  className="min-h-0 min-w-0 flex-1 border-0 border-b border-border px-0"
                  render={stepperRender}
                >
                  <HugeiconsIcon
                    aria-hidden="true"
                    className="size-3"
                    icon={ArrowUp01Icon}
                    strokeWidth={2}
                  />
                </NumberInputIncrement>
                <NumberInputDecrement
                  aria-label={decrementLabel ?? text.decrement}
                  className="min-h-0 min-w-0 flex-1 border-0 px-0"
                  render={stepperRender}
                >
                  <HugeiconsIcon
                    aria-hidden="true"
                    className="size-3"
                    icon={ArrowDown01Icon}
                    strokeWidth={2}
                  />
                </NumberInputDecrement>
              </div>
            ) : null}
          </NumberInputGroup>
        )}
      </UiNumberInput>
    </UiLocaleProvider>
  );
};
NumberInput.displayName = "NumberInput";

export interface NumberInputGroupOwnProps {
  /**
   * Visual style variant of the group container.
   * @default "default"
   */
  variant?: NumberInputGroupVariantProps["variant"];
  /**
   * Size variant of the group container.
   * @default "md"
   */
  size?: NumberInputGroupVariantProps["size"];
  /**
   * Custom class name, as a string or a function of `NumberInputState`.
   */
  className?: UiNumberInputGroupProps["className"];
}

export type NumberInputGroupProps = Omit<UiNumberInputGroupProps, keyof NumberInputGroupOwnProps> &
  NumberInputGroupOwnProps;

export const NumberInputGroup = ({ className, size, variant, ...props }: NumberInputGroupProps) => (
  <UiNumberInputGroup
    className={mergePartClassName<NumberInputState>(
      numberInputGroupVariants({ size, variant }),
      className,
    )}
    {...props}
  />
);
NumberInputGroup.displayName = "NumberInputGroup";

export type NumberInputControlProps = UiNumberInputControlProps;

export const NumberInputControl = ({ className, ...props }: NumberInputControlProps) => (
  <UiNumberInputControl
    className={mergePartClassName<NumberInputState>(
      "placeholder:text-muted-foreground h-full w-full min-w-0 flex-1 bg-transparent px-2.5 text-center text-sm outline-none",
      className,
    )}
    {...props}
  />
);
NumberInputControl.displayName = "NumberInputControl";

export type NumberInputDecrementProps = UiNumberInputDecrementProps & UiLabelProps<"numberInput">;

export const NumberInputDecrement = ({
  children,
  className,
  locale,
  labels,
  ...props
}: NumberInputDecrementProps) => {
  const text = useUiLabels("numberInput", { locale, labels });
  return (
    <UiNumberInputDecrement
      aria-label={text.decrement}
      className={mergePartClassName<NumberInputButtonState>(
        `${numberInputButtonBase} border-border border-e`,
        className,
      )}
      {...props}
    >
      {children ?? (
        <HugeiconsIcon
          aria-hidden="true"
          className="size-3.5"
          icon={MinusSignIcon}
          strokeWidth={2}
        />
      )}
    </UiNumberInputDecrement>
  );
};
NumberInputDecrement.displayName = "NumberInputDecrement";

export type NumberInputIncrementProps = UiNumberInputIncrementProps & UiLabelProps<"numberInput">;

export const NumberInputIncrement = ({
  children,
  className,
  locale,
  labels,
  ...props
}: NumberInputIncrementProps) => {
  const text = useUiLabels("numberInput", { locale, labels });
  return (
    <UiNumberInputIncrement
      aria-label={text.increment}
      className={mergePartClassName<NumberInputButtonState>(
        `${numberInputButtonBase} border-border border-s`,
        className,
      )}
      {...props}
    >
      {children ?? (
        <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Add01Icon} strokeWidth={2} />
      )}
    </UiNumberInputIncrement>
  );
};
NumberInputIncrement.displayName = "NumberInputIncrement";

export type NumberInputScrubAreaProps = UiNumberInputScrubAreaProps;

export const NumberInputScrubArea = ({ className, ...props }: NumberInputScrubAreaProps) => (
  <UiNumberInputScrubArea
    className={mergePartClassName<NumberInputState>("cursor-ew-resize select-none", className)}
    {...props}
  />
);
NumberInputScrubArea.displayName = "NumberInputScrubArea";

export type NumberInputScrubAreaCursorProps = UiNumberInputScrubAreaCursorProps;

export const NumberInputScrubAreaCursor = ({
  className,
  ...props
}: NumberInputScrubAreaCursorProps) => (
  <UiNumberInputScrubAreaCursor
    className={mergePartClassName<NumberInputState>(
      "pointer-events-none cursor-ew-resize",
      className,
    )}
    {...props}
  />
);
NumberInputScrubAreaCursor.displayName = "NumberInputScrubAreaCursor";

export { createNumberInputController } from "@ui-sdk/react/number-input";

export type {
  NumberInputApi,
  NumberInputButtonProps,
  NumberInputButtonState,
  NumberInputChangeOptions,
  NumberInputController,
  NumberInputOptions,
  NumberInputPrimitive,
  NumberInputState,
  NumberInputValueChangeReason,
} from "@ui-sdk/react/number-input";
