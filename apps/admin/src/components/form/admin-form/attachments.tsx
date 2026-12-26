import type { QueryKey } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import {
  AttachmentField,
  type AttachmentValue,
  type useAttachmentField,
} from "../../attachments/attachment-field";
import type { FilePickerQuery } from "../../attachments/file-picker";
import { useFieldContext } from "./context";
import { type FieldPresentation, Control } from "./control";

function attachmentValuesEqual(
  a: AttachmentValue | undefined,
  b: AttachmentValue | undefined,
): boolean {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((item, index) => item === b[index]);
}

export function AttachmentsField<TKey extends QueryKey>({
  attachment,
  disabled,
  queryCandidates,
  ...presentation
}: FieldPresentation & {
  attachment: ReturnType<typeof useAttachmentField>;
  disabled?: boolean;
  queryCandidates?: FilePickerQuery<TKey>;
}) {
  const field = useFieldContext<AttachmentValue>();
  const lastAttachmentValueRef = useRef<AttachmentValue>(attachment.value);
  const { clear, initialValue, reset, subscribe } = attachment;

  useEffect(() => {
    return subscribe((next) => {
      lastAttachmentValueRef.current = next;
      if (!attachmentValuesEqual(field.state.value, next)) {
        field.handleChange(next);
      }
    });
  }, [field, subscribe]);

  useEffect(() => {
    if (attachmentValuesEqual(field.state.value, lastAttachmentValueRef.current)) return;
    if (attachmentValuesEqual(field.state.value, initialValue)) {
      lastAttachmentValueRef.current = initialValue;
      reset({ silent: true });
    } else if (Array.isArray(field.state.value) && field.state.value.length === 0) {
      lastAttachmentValueRef.current = [];
      clear({ silent: true });
    }
  }, [clear, field.state.value, initialValue, reset]);

  return (
    <Control {...presentation} group>
      {(attrs) => (
        <AttachmentField
          aria-describedby={attrs["aria-describedby"]}
          aria-invalid={attrs["aria-invalid"]}
          aria-labelledby={attrs["aria-labelledby"]}
          disabled={disabled}
          field={attachment}
          id={attrs.id}
          queryCandidates={queryCandidates}
        />
      )}
    </Control>
  );
}
