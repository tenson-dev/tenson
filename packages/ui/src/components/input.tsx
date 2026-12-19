import { Input as InputPrimitive } from "@ui-sdk/react/input";
import { cn } from "cn";
import * as React from "react";

import { mergePartClassName } from "../lib/merge-part-class-name";

function Input({
  className,
  type,
  variant = "default",
  ...props
}: React.ComponentProps<typeof InputPrimitive> & {
  variant?: "default" | "filled";
}) {
  return (
    <InputPrimitive
      data-variant={variant}
      type={type}
      className={mergePartClassName(
        cn(
          "h-9 w-full min-w-0 rounded-lg border px-3 py-1 text-base transition-[color,box-shadow,background-color] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
          variant === "filled"
            ? "border-transparent bg-input/50"
            : "border-input bg-background shadow-xs",
          "data-readonly:cursor-default data-readonly:bg-muted data-readonly:text-foreground/65 data-readonly:caret-transparent data-readonly:shadow-none data-readonly:focus-visible:border-muted-foreground data-readonly:focus-visible:ring-0",
        ),
        className,
      )}
      {...props}
    />
  );
}

export { Input };
