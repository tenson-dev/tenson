import { Textarea as TextareaPrimitive } from "@ui-sdk/react/textarea";
import { cn } from "cn";
import * as React from "react";

import { mergePartClassName } from "../lib/merge-part-class-name";

function Textarea({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof TextareaPrimitive> & {
  variant?: "default" | "filled";
}) {
  return (
    <TextareaPrimitive
      data-variant={variant}
      className={mergePartClassName(
        cn(
          "flex field-sizing-content min-h-16 w-full resize-none rounded-lg border px-3 py-3 text-base transition-[color,box-shadow,background-color] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
          variant === "filled"
            ? "border-transparent bg-input/50"
            : "border-input bg-background shadow-xs",
        ),
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
