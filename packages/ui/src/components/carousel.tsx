"use client";

import { ArrowLeft01Icon, ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import * as CarouselPrimitive from "@ui-sdk/react/carousel";
import { renderElement } from "@ui-sdk/react/primitive";
import { Button } from "@workspace/ui/components/button";
import { cn } from "cn";
import * as React from "react";

import { type UiLabelProps, useUiLabels } from "../lib/labels";
import { UiLocaleProvider, useUiLocale } from "../lib/locale";

function Carousel({
  orientation = "horizontal",
  className,
  locale,
  labels,
  render,
  "aria-roledescription": description,
  ...props
}: React.ComponentProps<typeof CarouselPrimitive.Carousel> & UiLabelProps<"carousel">) {
  const currentLocale = useUiLocale(locale);
  const text = useUiLabels("carousel", { locale: currentLocale, labels });
  return (
    <UiLocaleProvider locale={currentLocale}>
      <CarouselPrimitive.Carousel
        orientation={orientation}
        className={cn("group/carousel relative", className)}
        {...props}
        render={(slotProps, state) =>
          renderElement(
            "div",
            { ...slotProps, "aria-roledescription": description ?? text.description },
            render,
            state,
          )
        }
      />
    </UiLocaleProvider>
  );
}

function CarouselContent({
  className,
  ...props
}: React.ComponentProps<typeof CarouselPrimitive.CarouselContent>) {
  return (
    <CarouselPrimitive.CarouselViewport className="overflow-hidden outline-none">
      <CarouselPrimitive.CarouselContent
        className={cn(
          "flex group-data-horizontal/carousel:-ml-4 group-data-vertical/carousel:-mt-4 group-data-vertical/carousel:flex-col",
          className,
        )}
        {...props}
      />
    </CarouselPrimitive.CarouselViewport>
  );
}

function CarouselItem({
  className,
  locale,
  labels,
  render,
  "aria-roledescription": description,
  ...props
}: React.ComponentProps<typeof CarouselPrimitive.CarouselItem> & UiLabelProps<"carousel">) {
  const text = useUiLabels("carousel", { locale, labels });
  return (
    <CarouselPrimitive.CarouselItem
      className={cn(
        "min-w-0 shrink-0 grow-0 basis-full group-data-horizontal/carousel:pl-4 group-data-vertical/carousel:pt-4",
        className,
      )}
      {...props}
      render={(slotProps, state) =>
        renderElement(
          "div",
          { ...slotProps, "aria-roledescription": description ?? text.slide },
          render,
          state,
        )
      }
    />
  );
}

function CarouselPrevious({
  className,
  variant = "outline",
  size = "icon-sm",
  locale,
  labels,
  ...props
}: React.ComponentProps<typeof CarouselPrimitive.CarouselPrevious> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size"> &
  UiLabelProps<"carousel">) {
  const text = useUiLabels("carousel", { locale, labels });
  return (
    <CarouselPrimitive.CarouselPrevious
      aria-label={text.previous}
      render={<Button variant={variant} size={size} />}
      className={cn(
        "absolute touch-manipulation rounded-full group-data-horizontal/carousel:inset-y-0 group-data-horizontal/carousel:-left-12 group-data-horizontal/carousel:my-auto group-data-vertical/carousel:-top-12 group-data-vertical/carousel:left-1/2 group-data-vertical/carousel:-translate-x-1/2 group-data-vertical/carousel:rotate-90 data-disabled:pointer-events-none data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <HugeiconsIcon icon={ArrowLeft01Icon} strokeWidth={2} />
      <span className="sr-only">{text.previous}</span>
    </CarouselPrimitive.CarouselPrevious>
  );
}

function CarouselNext({
  className,
  variant = "outline",
  size = "icon-sm",
  locale,
  labels,
  ...props
}: React.ComponentProps<typeof CarouselPrimitive.CarouselNext> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size"> &
  UiLabelProps<"carousel">) {
  const text = useUiLabels("carousel", { locale, labels });
  return (
    <CarouselPrimitive.CarouselNext
      aria-label={text.next}
      render={<Button variant={variant} size={size} />}
      className={cn(
        "absolute touch-manipulation rounded-full group-data-horizontal/carousel:inset-y-0 group-data-horizontal/carousel:-right-12 group-data-horizontal/carousel:my-auto group-data-vertical/carousel:-bottom-12 group-data-vertical/carousel:left-1/2 group-data-vertical/carousel:-translate-x-1/2 group-data-vertical/carousel:rotate-90 data-disabled:pointer-events-none data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} />
      <span className="sr-only">{text.next}</span>
    </CarouselPrimitive.CarouselNext>
  );
}

const createCarouselController = CarouselPrimitive.createCarouselController;

export {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselPrevious,
  CarouselNext,
  createCarouselController,
};
