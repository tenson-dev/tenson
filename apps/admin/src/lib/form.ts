export interface FieldErrorMeta {
  readonly isTouched: boolean;
  readonly isValid: boolean;
  readonly errors: readonly unknown[];
}

export function isFieldInvalid(meta: Pick<FieldErrorMeta, "isTouched" | "isValid">): boolean {
  return meta.isTouched && !meta.isValid;
}

export function toFieldErrors(errors: readonly unknown[]): Array<{ message?: string }> {
  const result: Array<{ message?: string }> = [];
  for (const error of errors) {
    if (typeof error === "string" && error.length > 0) {
      result.push({ message: error });
    } else if (
      error &&
      typeof error === "object" &&
      "message" in error &&
      typeof error.message === "string" &&
      error.message.length > 0
    ) {
      result.push({ message: error.message });
    }
  }
  return result;
}
