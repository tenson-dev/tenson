"use client";

import { Alert02Icon, CheckmarkCircle02Icon, CodeIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import { type ComponentProps, type KeyboardEvent, useId, useMemo } from "react";

import { Button } from "../components/button";
import { Textarea } from "../components/textarea";
import { type UiLabelProps, useUiLabels } from "../lib/labels";

export type JsonValidationResult =
  | { readonly valid: true; readonly value: unknown }
  | {
      readonly valid: false;
      readonly reason: "syntax" | "not_object";
      readonly message: string;
      readonly line?: number;
      readonly column?: number;
    };

function extractLineColumn(raw: string, errorMessage: string): { line?: number; column?: number } {
  const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(errorMessage);
  if (lineColMatch) {
    return { line: Number(lineColMatch[1]), column: Number(lineColMatch[2]) };
  }
  const posMatch = /position\s+(\d+)/i.exec(errorMessage);
  if (posMatch) {
    const pos = Math.min(Number(posMatch[1]), raw.length);
    const prefix = raw.slice(0, pos);
    const lines = prefix.split("\n");
    return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
  }
  return {};
}

export function validateJsonText(
  raw: string,
  options?: { allowEmpty?: boolean; expectObject?: boolean },
): JsonValidationResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    if (options?.allowEmpty ?? true) {
      return { valid: true, value: undefined };
    }
    return { valid: false, reason: "syntax", message: "Unexpected end of JSON input" };
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      options?.expectObject &&
      (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    ) {
      return { valid: false, reason: "not_object", message: "Expected a JSON object" };
    }
    return { valid: true, value: parsed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const { line, column } = extractLineColumn(trimmed, message);
    return { valid: false, reason: "syntax", message, line, column };
  }
}

export interface JsonEditorProps
  extends
    Pick<
      ComponentProps<"textarea">,
      | "id"
      | "name"
      | "className"
      | "disabled"
      | "readOnly"
      | "required"
      | "placeholder"
      | "rows"
      | "onBlur"
      | "aria-label"
      | "aria-labelledby"
      | "aria-describedby"
      | "aria-invalid"
    >,
    UiLabelProps<"jsonEditor"> {
  value: string;
  onValueChange: (next: string) => void;
  allowEmpty?: boolean;
  expectObject?: boolean;
  showToolbar?: boolean;
  onValidityChange?: (result: JsonValidationResult) => void;
}

export function JsonEditor({
  allowEmpty = true,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  className,
  disabled,
  expectObject = false,
  id,
  labels,
  locale,
  onBlur,
  onValidityChange,
  onValueChange,
  placeholder,
  readOnly,
  required,
  rows = 6,
  showToolbar = true,
  value,
  ...textareaProps
}: JsonEditorProps) {
  const text = useUiLabels("jsonEditor", { locale, labels });
  const generatedId = useId();
  const statusId = `${id ?? generatedId}-json-status`;
  const validation = useMemo(
    () => validateJsonText(value, { allowEmpty: allowEmpty && !required, expectObject }),
    [allowEmpty, expectObject, required, value],
  );
  const isEmpty = value.trim().length === 0;
  const isInvalid = !validation.valid;

  const updateValue = (next: string) => {
    onValueChange(next);
    if (onValidityChange) {
      onValidityChange(
        validateJsonText(next, { allowEmpty: allowEmpty && !required, expectObject }),
      );
    }
  };

  const handleFormat = (spaces: number) => {
    if (!validation.valid || isEmpty) return;
    updateValue(JSON.stringify(validation.value, null, spaces));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Tab" || event.shiftKey || disabled || readOnly) return;
    event.preventDefault();
    const target = event.currentTarget;
    const start = target.selectionStart;
    const end = target.selectionEnd;
    const next = `${value.slice(0, start)}  ${value.slice(end)}`;
    updateValue(next);
    requestAnimationFrame(() => {
      target.selectionStart = start + 2;
      target.selectionEnd = start + 2;
    });
  };

  const describedBy =
    [ariaDescribedBy, isInvalid ? statusId : undefined].filter(Boolean).join(" ") || undefined;

  const errorDetail =
    !validation.valid && validation.reason === "not_object"
      ? text.objectRequired
      : !validation.valid
        ? validation.line !== undefined && validation.column !== undefined
          ? `${text.invalid} (${text.lineCol(validation.line, validation.column)}): ${validation.message}`
          : `${text.invalid}: ${validation.message}`
        : null;

  return (
    <div
      className={cn(
        "overflow-hidden rounded-lg border border-input bg-background transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30",
        (isInvalid || ariaInvalid) &&
          "border-destructive focus-within:border-destructive focus-within:ring-destructive/20",
        className,
      )}
      data-invalid={isInvalid || ariaInvalid ? "" : undefined}
      data-slot="json-editor"
    >
      {showToolbar ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-2.5 py-1.5">
          <div className="flex items-center gap-1.5 text-xs">
            <HugeiconsIcon
              aria-hidden="true"
              className="size-3.5 text-muted-foreground"
              icon={CodeIcon}
              strokeWidth={2}
            />
            {isInvalid ? (
              <span className="inline-flex items-center gap-1 font-medium text-destructive">
                <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Alert02Icon} />
                {text.invalid}
              </span>
            ) : !isEmpty ? (
              <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                <HugeiconsIcon
                  aria-hidden="true"
                  className="size-3.5"
                  icon={CheckmarkCircle02Icon}
                />
                {text.valid}
              </span>
            ) : (
              <span className="font-mono text-[11px] text-muted-foreground">JSON</span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Button
              disabled={disabled || readOnly || isInvalid || isEmpty}
              onClick={() => handleFormat(2)}
              size="xs"
              type="button"
              variant="ghost"
            >
              {text.format}
            </Button>
            <Button
              disabled={disabled || readOnly || isInvalid || isEmpty}
              onClick={() => handleFormat(0)}
              size="xs"
              type="button"
              variant="ghost"
            >
              {text.minify}
            </Button>
          </div>
        </div>
      ) : null}

      <Textarea
        {...textareaProps}
        aria-describedby={describedBy}
        aria-invalid={isInvalid || ariaInvalid || undefined}
        className="min-h-24 rounded-none border-0 bg-transparent px-3 py-2 font-mono text-xs shadow-none focus-visible:border-0 focus-visible:ring-0"
        disabled={disabled}
        id={id}
        onBlur={onBlur}
        onChange={(event) => updateValue(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder ?? "{}"}
        readOnly={readOnly}
        required={required}
        rows={rows}
        spellCheck={false}
        value={value}
      />

      {errorDetail ? (
        <div
          className="border-t border-destructive/20 bg-destructive/5 px-3 py-1.5 text-start text-xs text-destructive"
          data-slot="json-editor-error"
          id={statusId}
          role="alert"
        >
          {errorDetail}
        </div>
      ) : null}
    </div>
  );
}
JsonEditor.displayName = "JsonEditor";
