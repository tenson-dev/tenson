import { lazyRouteComponent } from "@tanstack/react-router";
import { JsonEditor as UiJsonEditor, type JsonEditorProps } from "@tenson/ui/blocks/json-editor";
import type { JSONContent, RichTextEditorProps } from "@tenson/ui/blocks/rich-text-editor";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { Suspense } from "react";
import { useLocale } from "use-intl";

import { useFieldContext } from "./context";
import { type FieldPresentation, Control } from "./control";

const LazyRichTextEditor = lazyRouteComponent(
  () => import("@tenson/ui/blocks/rich-text-editor"),
  "RichTextEditor",
);

export function preloadRichTextEditor() {
  void LazyRichTextEditor.preload?.();
}

export function RichTextEditorField({
  className,
  disabled,
  image,
  placeholder,
  readOnly,
  video,
  ...presentation
}: FieldPresentation &
  Pick<
    RichTextEditorProps,
    "className" | "disabled" | "image" | "placeholder" | "readOnly" | "video"
  >) {
  const field = useFieldContext<JSONContent>();
  const locale = useLocale();
  return (
    <Control {...presentation} group>
      {(attrs) => (
        <Suspense fallback={<Skeleton className="h-44 w-full rounded-lg" />}>
          <LazyRichTextEditor
            aria-describedby={attrs["aria-describedby"]}
            aria-invalid={attrs["aria-invalid"]}
            aria-labelledby={attrs["aria-labelledby"]}
            className={className}
            disabled={disabled}
            image={image}
            locale={locale}
            onBlur={field.handleBlur}
            onChange={field.handleChange}
            placeholder={placeholder}
            readOnly={readOnly}
            value={field.state.value}
            video={video}
          />
        </Suspense>
      )}
    </Control>
  );
}

export function JsonEditorField({
  allowEmpty,
  className,
  disabled,
  expectObject,
  placeholder,
  readOnly,
  rows,
  showToolbar,
  ...presentation
}: FieldPresentation &
  Pick<
    JsonEditorProps,
    | "allowEmpty"
    | "className"
    | "disabled"
    | "expectObject"
    | "placeholder"
    | "readOnly"
    | "rows"
    | "showToolbar"
  >) {
  const field = useFieldContext<string>();
  const locale = useLocale();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <UiJsonEditor
          {...attrs}
          allowEmpty={allowEmpty}
          className={className}
          disabled={disabled}
          expectObject={expectObject}
          locale={locale}
          name={field.name}
          onBlur={field.handleBlur}
          onValueChange={field.handleChange}
          placeholder={placeholder}
          readOnly={readOnly}
          required={presentation.required}
          rows={rows}
          showToolbar={showToolbar}
          value={field.state.value}
        />
      )}
    </Control>
  );
}
