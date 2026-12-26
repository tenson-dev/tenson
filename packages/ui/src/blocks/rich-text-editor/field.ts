"use client";

import { useFieldControl } from "@ui-sdk/react/field";

const stringAttr = (
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined => {
  const entry = record?.[key];
  return typeof entry === "string" ? entry : undefined;
};

interface EditorAttributeOptions {
  ariaDescribedBy?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  disabled: boolean;
  id?: string;
  invalid: boolean;
  readOnly: boolean;
}

export const buildEditorAttributes = ({
  ariaDescribedBy,
  ariaLabel,
  ariaLabelledBy,
  disabled,
  id,
  invalid,
  readOnly,
}: EditorAttributeOptions): Record<string, string> => {
  const attributes: Record<string, string> = {
    class: "tiptap-content",
    role: "textbox",
    "aria-multiline": "true",
    "aria-readonly": String(readOnly),
  };
  if (id) {
    attributes.id = id;
  }
  if (ariaLabel) {
    attributes["aria-label"] = ariaLabel;
  }
  if (ariaLabelledBy) {
    attributes["aria-labelledby"] = ariaLabelledBy;
  }
  if (ariaDescribedBy) {
    attributes["aria-describedby"] = ariaDescribedBy;
  }
  if (disabled) {
    attributes["aria-disabled"] = "true";
    attributes.tabindex = "-1";
  }
  if (invalid) {
    attributes["aria-invalid"] = "true";
  }
  return attributes;
};

export const useResolvedFieldState = ({
  ariaDescribedBy,
  ariaLabelledBy,
  disabled,
  id,
  invalid,
  readOnly,
}: {
  ariaDescribedBy?: string;
  ariaLabelledBy?: string;
  disabled?: boolean;
  id?: string;
  invalid?: boolean;
  readOnly: boolean;
}) => {
  const field = useFieldControl({ id });
  const fieldProps = field?.props({
    id,
    "aria-describedby": ariaDescribedBy,
    "aria-labelledby": ariaLabelledBy,
  }) as Record<string, unknown> | undefined;

  const isDisabled = disabled ?? field?.disabled ?? false;
  const isInvalid = invalid ?? fieldProps?.["aria-invalid"] === "true";
  const isEditable = !(readOnly || isDisabled);

  return {
    isDisabled,
    isEditable,
    isInvalid,
    resolvedDescribedBy: stringAttr(fieldProps, "aria-describedby") ?? ariaDescribedBy,
    resolvedId: stringAttr(fieldProps, "id") ?? id,
    resolvedLabelledBy: stringAttr(fieldProps, "aria-labelledby") ?? ariaLabelledBy,
  };
};
