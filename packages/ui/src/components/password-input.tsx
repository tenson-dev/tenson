"use client";

import { ViewIcon, ViewOffIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  PasswordInput as UiPasswordInput,
  PasswordInputControl as UiPasswordInputControl,
  PasswordInputToggle as UiPasswordInputToggle,
} from "@ui-sdk/react/password-input";
import type { PasswordInputState } from "@ui-sdk/react/password-input";
import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import type { ComponentProps, ReactNode } from "react";

import { type UiLabelProps, useUiLabels } from "../lib/labels";
import { UiLocaleProvider, useUiLocale } from "../lib/locale";
import { mergePartClassName } from "../lib/merge-part-class-name";

export const passwordInputVariants = cva(
  [
    "inline-flex w-full max-w-full items-center overflow-hidden font-sans text-foreground",
    "transition-[color,background-color,border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none",
    "focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30",
    "has-[[aria-invalid=true],[data-invalid]]:border-destructive has-[[aria-invalid=true],[data-invalid]]:focus-within:border-destructive has-[[aria-invalid=true],[data-invalid]]:focus-within:ring-destructive/20 data-invalid:border-destructive",
    "data-disabled:cursor-not-allowed data-disabled:opacity-50",
    "data-readonly:bg-muted",
    "[&_[data-slot=password-input-control]]:h-full [&_[data-slot=password-input-control]]:w-full [&_[data-slot=password-input-control]]:min-w-0 [&_[data-slot=password-input-control]]:flex-1 [&_[data-slot=password-input-control]]:bg-transparent [&_[data-slot=password-input-control]]:outline-none [&_[data-slot=password-input-control]]:placeholder:text-muted-foreground",
    "[&_[data-slot=password-input-prefix]+[data-slot=password-input-control]]:ps-2",
  ],
  {
    variants: {
      variant: {
        default: "border border-input bg-background shadow-xs",
        filled: "border border-transparent bg-input/50 focus-within:bg-background",
      },
      size: {
        sm: [
          "h-8 rounded-md text-xs",
          "[&_[data-slot=password-input-control]]:px-2.5 [&_[data-slot=password-input-control]]:text-xs",
          "[&_[data-slot=password-input-toggle]]:h-6 [&_[data-slot=password-input-toggle]]:min-w-6 [&_[data-slot=password-input-toggle]]:px-1.5 [&_[data-slot=password-input-toggle]]:text-xs",
        ],
        md: [
          "h-9 rounded-lg text-sm",
          "[&_[data-slot=password-input-control]]:px-3 [&_[data-slot=password-input-control]]:text-sm",
          "[&_[data-slot=password-input-toggle]]:h-7 [&_[data-slot=password-input-toggle]]:min-w-7 [&_[data-slot=password-input-toggle]]:px-2 [&_[data-slot=password-input-toggle]]:text-xs",
        ],
        lg: [
          "h-10 rounded-lg text-sm",
          "[&_[data-slot=password-input-control]]:px-3.5 [&_[data-slot=password-input-control]]:text-sm",
          "[&_[data-slot=password-input-toggle]]:h-8 [&_[data-slot=password-input-toggle]]:min-w-8 [&_[data-slot=password-input-toggle]]:px-2 [&_[data-slot=password-input-toggle]]:text-sm",
        ],
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  },
);

type UiPasswordInputProps = ComponentProps<typeof UiPasswordInput>;
type UiPasswordInputControlProps = ComponentProps<typeof UiPasswordInputControl>;
type UiPasswordInputToggleProps = ComponentProps<typeof UiPasswordInputToggle>;
type PasswordInputVariantProps = VariantProps<typeof passwordInputVariants>;

export interface PasswordInputOwnProps extends UiLabelProps<"password"> {
  /**
   * Visual style variant of the password input.
   * @default "default"
   */
  variant?: PasswordInputVariantProps["variant"];
  /**
   * Size variant of the password input.
   * @default "md"
   */
  size?: PasswordInputVariantProps["size"];
  /** Associates an external label with the built-in native input. */
  inputId?: string;
  /**
   * Placeholder text passed to the built-in `PasswordInputControl` when `children` is omitted.
   */
  placeholder?: string;
  /**
   * Leading prefix content (such as a lock icon) rendered inside the container when `children` is omitted.
   */
  prefix?: ReactNode;
  /**
   * Whether to render the built-in visibility toggle button when `children` is omitted.
   * @default true
   */
  showToggle?: boolean;
  /**
   * Accessible name for the built-in visibility toggle button (`aria-pressed` communicates the current visible state).
   */
  toggleLabel?: string;
  /**
   * Native regex pattern forwarded to the built-in `PasswordInputControl` when `children` is omitted.
   */
  pattern?: string;
  /**
   * Minimum character length forwarded to the built-in `PasswordInputControl` when `children` is omitted.
   */
  minLength?: number;
  /**
   * Maximum character length forwarded to the built-in `PasswordInputControl` when `children` is omitted.
   */
  maxLength?: number;
  /**
   * Validation hint forwarded to the built-in `PasswordInputControl` when `children` is omitted.
   */
  inputTitle?: string;
  /**
   * Controlled password value.
   */
  value?: UiPasswordInputProps["value"];
  /**
   * Initial password value when uncontrolled.
   */
  defaultValue?: UiPasswordInputProps["defaultValue"];
  /**
   * Callback fired whenever the password value changes.
   */
  onValueChange?: UiPasswordInputProps["onValueChange"];
  /**
   * Controlled visibility state (`true` reveals plaintext).
   */
  visible?: UiPasswordInputProps["visible"];
  /**
   * Initial visibility state when uncontrolled.
   * @default false
   */
  defaultVisible?: UiPasswordInputProps["defaultVisible"];
  /**
   * Callback fired when password visibility toggles.
   */
  onVisibleChange?: UiPasswordInputProps["onVisibleChange"];
  /**
   * Browser autofill hint (such as `"current-password"` or `"new-password"`).
   */
  autoComplete?: UiPasswordInputProps["autoComplete"];
  /**
   * Disables the input and toggle button.
   * @default false
   */
  disabled?: UiPasswordInputProps["disabled"];
  /**
   * Makes the input read-only while remaining focusable.
   * @default false
   */
  readOnly?: UiPasswordInputProps["readOnly"];
  /**
   * Marks the password field as required for form validation.
   * @default false
   */
  required?: UiPasswordInputProps["required"];
  /**
   * Form field name.
   */
  name?: UiPasswordInputProps["name"];
  /**
   * Custom class name, as a string or a function of `PasswordInputState`.
   */
  className?: UiPasswordInputProps["className"];
}

/** Omit `children` for a ready-to-use password input with a built-in visibility toggle, or pass `PasswordInputControl` and `PasswordInputToggle` for full composition. */
export type PasswordInputProps = Omit<UiPasswordInputProps, keyof PasswordInputOwnProps> &
  PasswordInputOwnProps;

export const PasswordInput = ({
  "aria-invalid": ariaInvalid,
  children,
  className,
  inputId,
  inputTitle,
  maxLength,
  minLength,
  pattern,
  placeholder,
  prefix,
  showToggle = true,
  size,
  toggleLabel,
  locale,
  labels,
  variant,
  ...props
}: PasswordInputProps) => {
  const currentLocale = useUiLocale(locale);
  const prefixNode =
    prefix !== undefined && prefix !== null ? (
      <span
        className="inline-flex shrink-0 items-center ps-2.5 text-muted-foreground select-none [&_svg]:size-4 [&_svg]:shrink-0"
        data-slot="password-input-prefix"
      >
        {prefix}
      </span>
    ) : null;

  return (
    <UiLocaleProvider locale={currentLocale}>
      <UiPasswordInput
        aria-invalid={ariaInvalid}
        className={mergePartClassName<PasswordInputState>(
          passwordInputVariants({ size, variant }),
          className,
        )}
        {...props}
      >
        {children ?? (
          <>
            {prefixNode}
            <PasswordInputControl
              aria-invalid={ariaInvalid}
              id={inputId}
              maxLength={maxLength}
              minLength={minLength}
              pattern={pattern}
              placeholder={placeholder}
              title={inputTitle}
            />
            {showToggle ? (
              <PasswordInputToggle
                aria-label={toggleLabel ?? labels?.toggle}
                render={
                  inputId
                    ? (toggleProps) => <button {...toggleProps} aria-controls={inputId} />
                    : undefined
                }
              />
            ) : null}
          </>
        )}
      </UiPasswordInput>
    </UiLocaleProvider>
  );
};
PasswordInput.displayName = "PasswordInput";

export type PasswordInputControlProps = UiPasswordInputControlProps;

export const PasswordInputControl = ({ className, ...props }: PasswordInputControlProps) => (
  <UiPasswordInputControl
    className={mergePartClassName<PasswordInputState>(
      "placeholder:text-muted-foreground h-full w-full min-w-0 flex-1 bg-transparent px-3 text-sm outline-none",
      className,
    )}
    {...props}
  />
);
PasswordInputControl.displayName = "PasswordInputControl";

export type PasswordInputToggleProps = UiPasswordInputToggleProps & UiLabelProps<"password">;

export const PasswordInputToggle = ({
  children,
  className,
  locale,
  labels,
  "aria-label": ariaLabel,
  ...props
}: PasswordInputToggleProps) => {
  const text = useUiLabels("password", { locale, labels });
  return (
    <UiPasswordInputToggle
      aria-label={ariaLabel ?? text.toggle}
      className={mergePartClassName<PasswordInputState>(
        [
          "font-sans rounded-md text-muted-foreground hover:text-foreground me-1 inline-flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 border border-transparent bg-transparent px-2 text-xs font-medium no-underline select-none",
          "ease-out transition-colors duration-150 motion-reduce:transition-none",
          "not-data-disabled:not-disabled:hover:bg-muted not-data-disabled:not-disabled:active:bg-accent",
          "focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-2 focus-visible:outline-transparent",
          "data-disabled:cursor-not-allowed data-disabled:opacity-50 disabled:cursor-not-allowed disabled:opacity-50",
        ].join(" "),
        className,
      )}
      {...props}
    >
      {children ??
        (({ visible }) => (
          <HugeiconsIcon
            aria-hidden="true"
            className="size-4"
            icon={visible ? ViewOffIcon : ViewIcon}
            strokeWidth={2}
          />
        ))}
    </UiPasswordInputToggle>
  );
};
PasswordInputToggle.displayName = "PasswordInputToggle";

export { createPasswordInputController } from "@ui-sdk/react/password-input";

export type {
  InputValueChangeReason,
  PasswordInputController,
  PasswordInputOptions,
  PasswordInputPrimitive,
  PasswordInputState,
  PasswordInputVisibleChangeReason,
} from "@ui-sdk/react/password-input";
