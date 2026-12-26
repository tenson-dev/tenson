import { lazyRouteComponent } from "@tanstack/react-router";
import type { PhoneInputProps } from "@tenson/ui/blocks/phone-input";
import { Input } from "@tenson/ui/components/input";
import { NumberInput, type NumberInputProps } from "@tenson/ui/components/number-input";
import {
  PasswordInput,
  PasswordInputControl,
  type PasswordInputProps,
  PasswordInputToggle,
} from "@tenson/ui/components/password-input";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { Textarea } from "@tenson/ui/components/textarea";
import { type ComponentProps, type ReactNode, Suspense } from "react";

import { useFieldContext } from "./context";
import { type FieldPresentation, Control } from "./control";

export function Text({
  className,
  autoComplete,
  disabled,
  maxLength,
  placeholder,
  type,
  children,
  ...presentation
}: FieldPresentation &
  Pick<
    ComponentProps<typeof Input>,
    "autoComplete" | "className" | "disabled" | "maxLength" | "placeholder" | "type"
  > & { children?: ReactNode }) {
  const field = useFieldContext<string>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <>
          <Input
            {...attrs}
            autoComplete={autoComplete}
            className={className}
            disabled={disabled}
            maxLength={maxLength}
            name={field.name}
            onChange={(event) => field.handleChange(event.target.value)}
            placeholder={placeholder}
            required={presentation.required}
            type={type}
            value={field.state.value}
          />
          {children}
        </>
      )}
    </Control>
  );
}

export function TextArea({
  className,
  disabled,
  maxLength,
  placeholder,
  rows,
  ...presentation
}: FieldPresentation &
  Pick<
    ComponentProps<typeof Textarea>,
    "className" | "disabled" | "maxLength" | "placeholder" | "rows"
  >) {
  const field = useFieldContext<string>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <Textarea
          {...attrs}
          className={className}
          disabled={disabled}
          maxLength={maxLength}
          name={field.name}
          onChange={(event) => field.handleChange(event.target.value)}
          placeholder={placeholder}
          required={presentation.required}
          rows={rows}
          value={field.state.value}
        />
      )}
    </Control>
  );
}

export function Password({
  autoComplete = "new-password",
  disabled,
  maxLength,
  placeholder,
  size,
  ...presentation
}: FieldPresentation &
  Pick<PasswordInputProps, "autoComplete" | "disabled" | "maxLength" | "placeholder" | "size">) {
  const field = useFieldContext<string>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <PasswordInput
          aria-invalid={attrs["aria-invalid"]}
          autoComplete={autoComplete}
          disabled={disabled}
          name={field.name}
          onValueChange={field.handleChange}
          required={presentation.required}
          size={size}
          value={field.state.value}
        >
          <PasswordInputControl {...attrs} maxLength={maxLength} placeholder={placeholder} />
          <PasswordInputToggle render={(props) => <button {...props} aria-controls={attrs.id} />} />
        </PasswordInput>
      )}
    </Control>
  );
}

// 登录表单也会注册 Phone，区号和号码规则延迟到用户准备填写手机号时加载。
const PhoneInput = lazyRouteComponent(() => import("@tenson/ui/blocks/phone-input"), "PhoneInput");

export function preloadPhoneInput() {
  void PhoneInput.preload?.();
}

export function Phone({
  defaultCountry = "CN",
  disabled,
  placeholder,
  showFlags,
  ...presentation
}: FieldPresentation &
  Partial<Pick<PhoneInputProps, "defaultCountry" | "disabled" | "placeholder" | "showFlags">>) {
  const field = useFieldContext<string>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <Suspense fallback={<Skeleton className="h-9 w-full" />}>
          <PhoneInput
            {...attrs}
            autoComplete="tel"
            defaultCountry={defaultCountry}
            disabled={disabled}
            name={field.name}
            onValueChange={(next) => field.handleChange(next ?? "")}
            placeholder={placeholder}
            required={presentation.required}
            showFlags={showFlags}
            value={field.state.value || null}
          />
        </Suspense>
      )}
    </Control>
  );
}

export function Numeric({
  controls,
  disabled,
  format,
  max,
  min,
  size,
  smallStep,
  step,
  placeholder,
  ...presentation
}: FieldPresentation &
  Pick<
    NumberInputProps,
    | "controls"
    | "disabled"
    | "format"
    | "max"
    | "min"
    | "size"
    | "smallStep"
    | "step"
    | "placeholder"
  >) {
  const field = useFieldContext<number | null>();
  return (
    <Control {...presentation}>
      {({ id, ...attrs }) => (
        <NumberInput
          {...attrs}
          controls={controls}
          disabled={disabled}
          format={format}
          inputId={id}
          max={max}
          min={min}
          name={field.name}
          onValueChange={field.handleChange}
          placeholder={placeholder}
          size={size}
          smallStep={smallStep}
          step={step}
          value={field.state.value ?? null}
        />
      )}
    </Control>
  );
}
