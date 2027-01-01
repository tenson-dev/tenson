import { useSelector } from "@tanstack/react-form";
import { formatFieldValidation } from "@tenson/shared";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@tenson/ui/components/field";
import { cn } from "@tenson/ui/lib/utils";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { useLocale, useTranslations } from "use-intl";

import { useFieldContext } from "./context";

export interface FieldPresentation {
  id?: string;
  label?: ReactNode;
  labelAction?: ReactNode;
  description?: ReactNode;
  descriptionClassName?: string;
  required?: boolean;
  fieldClassName?: string;
  labelClassName?: string;
}

interface ControlAttributes {
  id: string;
  "aria-invalid"?: true;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

interface ControlProps extends FieldPresentation {
  group?: boolean;
  horizontal?: boolean;
  layout?: "stacked" | "split";
  meta?: ReactNode;
  children: (attrs: ControlAttributes) => ReactNode;
}

export function Control({
  id,
  label,
  labelAction,
  description,
  descriptionClassName,
  required,
  fieldClassName,
  labelClassName,
  group,
  horizontal,
  layout = "stacked",
  meta: metaContent,
  children,
}: ControlProps) {
  const field = useFieldContext<unknown>();
  const locale = useLocale();
  const translate = useTranslations();
  const generatedId = useId();
  const pendingBlur = useRef<AbortController>(null);
  useEffect(() => () => pendingBlur.current?.abort(), []);
  const controlId = id ?? generatedId;
  const labelId = label == null ? undefined : `${controlId}-label`;
  const descriptionId = description == null ? undefined : `${controlId}-description`;
  const { meta, value } = field.state;
  const attempted = useSelector(field.form.store, (state) => state.submissionAttempts > 0);
  const invalid = (meta.isBlurred || attempted) && !meta.isValid;
  const errors = invalid
    ? meta.errors.flatMap((error) => {
        const message = formatFieldValidation(error, locale, translate, value);
        return message ? [{ message }] : [];
      })
    : [];
  const errorId = errors.length ? `${controlId}-error` : undefined;
  const describedBy = [descriptionId, errorId].filter(Boolean).join(" ") || undefined;
  const attributes = {
    id: controlId,
    "aria-invalid": invalid || undefined,
    "aria-labelledby": labelId,
    "aria-describedby": describedBy,
  } as const;

  const caption =
    label == null ? null : group ? (
      <FieldTitle className={labelClassName} id={labelId} required={required}>
        {label}
      </FieldTitle>
    ) : (
      <FieldLabel className={labelClassName} htmlFor={controlId} id={labelId} required={required}>
        {label}
      </FieldLabel>
    );

  const descriptionNode = descriptionId ? (
    <FieldDescription id={descriptionId} className={descriptionClassName}>
      {description}
    </FieldDescription>
  ) : null;

  const isSplit = layout === "split" && !horizontal;

  return (
    <Field
      orientation={horizontal ? "horizontal" : undefined}
      aria-describedby={group ? describedBy : undefined}
      aria-invalid={group ? attributes["aria-invalid"] : undefined}
      aria-labelledby={group ? labelId : undefined}
      className={cn(
        isSplit
          ? "grid gap-3 @lg:grid-cols-[minmax(0,1fr)_17rem] @lg:items-start @lg:gap-x-8"
          : "gap-1.5",
        horizontal && (descriptionNode || metaContent) ? "items-start gap-4" : undefined,
        fieldClassName,
      )}
      data-invalid={attributes["aria-invalid"]}
      onBlur={(event) => {
        // Tabbing between a composite control's buttons does not leave the field.
        const source = event.currentTarget;
        const destination = event.relatedTarget;
        if (source.contains(destination)) return;
        if (!destination?.matches(":active")) {
          field.handleBlur();
          return;
        }

        // Updating errors during a press can move the next control before the browser clicks it.
        pendingBlur.current?.abort();
        const release = new AbortController();
        pendingBlur.current = release;
        const finishBlur = () => {
          release.abort();
          pendingBlur.current = null;
          requestAnimationFrame(() => {
            if (source.isConnected) field.handleBlur();
          });
        };
        const options = { capture: true, once: true, signal: release.signal };
        source.ownerDocument.addEventListener("pointerup", finishBlur, options);
        source.ownerDocument.addEventListener("pointercancel", finishBlur, options);
      }}
    >
      {isSplit ? (
        <>
          <div className="min-w-0 space-y-1.5">
            {labelAction ? (
              <div className="flex flex-wrap items-center gap-2">
                {caption}
                {labelAction}
              </div>
            ) : (
              caption
            )}
            {descriptionNode}
            {metaContent}
          </div>
          <div className="min-w-0 space-y-1.5">
            {children(attributes)}
            {errorId ? <FieldError className="text-xs" id={errorId} errors={errors} /> : null}
          </div>
        </>
      ) : horizontal ? (
        <>
          <div className="min-w-0 flex-1 space-y-1">
            {labelAction ? (
              <div className="flex flex-wrap items-center gap-2">
                {caption}
                {labelAction}
              </div>
            ) : (
              caption
            )}
            {descriptionNode}
            {metaContent}
            {errorId ? <FieldError className="text-xs" id={errorId} errors={errors} /> : null}
          </div>
          <div className="shrink-0 pt-0.5">{children(attributes)}</div>
        </>
      ) : (
        <>
          {labelAction ? (
            <div className="flex items-center justify-between gap-2">
              {caption}
              {labelAction}
            </div>
          ) : (
            caption
          )}
          {children(attributes)}
          {descriptionNode}
          {metaContent}
          {errorId ? <FieldError className="text-xs" id={errorId} errors={errors} /> : null}
        </>
      )}
    </Field>
  );
}
