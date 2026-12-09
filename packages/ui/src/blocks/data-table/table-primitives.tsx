"use client";

import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import { cn } from "cn";
import type { ComponentProps } from "react";

export const tableVariants = cva(
  "w-full border-separate border-spacing-0 text-left font-sans text-sm text-foreground",
  {
    variants: {
      density: {
        compact: [
          "[&_th[data-slot=table-head]]:h-8 [&_th[data-slot=table-head]]:px-2.5 [&_th[data-slot=table-head]]:text-xs",
          "[&_td[data-slot=table-cell]]:px-2.5 [&_td[data-slot=table-cell]]:py-1.5 [&_td[data-slot=table-cell]]:text-xs",
        ],
        default: [
          "[&_th[data-slot=table-head]]:h-10 [&_th[data-slot=table-head]]:px-3 [&_th[data-slot=table-head]]:text-xs",
          "[&_td[data-slot=table-cell]]:px-3 [&_td[data-slot=table-cell]]:py-2.5 [&_td[data-slot=table-cell]]:text-sm",
        ],
        comfortable: [
          "[&_th[data-slot=table-head]]:h-11 [&_th[data-slot=table-head]]:px-4 [&_th[data-slot=table-head]]:text-xs",
          "[&_td[data-slot=table-cell]]:px-4 [&_td[data-slot=table-cell]]:py-3.5 [&_td[data-slot=table-cell]]:text-sm",
        ],
      },
      striped: {
        true: "[&_tbody[data-slot=table-body]>tr[data-slot=table-row]:nth-child(even):not([data-selected])]:bg-muted/45",
        false: "",
      },
      bordered: {
        true: [
          "[&_th[data-slot=table-head]:not(:last-child)]:border-e [&_th[data-slot=table-head]:not(:last-child)]:border-border",
          "[&_td[data-slot=table-cell]:not(:last-child)]:border-e [&_td[data-slot=table-cell]:not(:last-child)]:border-border",
        ],
        false: "",
      },
      stickyHeader: {
        true: "[&_thead[data-slot=table-header]]:sticky [&_thead[data-slot=table-header]]:top-0 [&_thead[data-slot=table-header]]:z-20",
        false: "",
      },
    },
    defaultVariants: {
      bordered: false,
      density: "default",
      stickyHeader: false,
      striped: false,
    },
  },
);

type TableVariantProps = VariantProps<typeof tableVariants>;

export interface TableOwnProps {
  /**
   * Row spacing density preset.
   * @default "default"
   */
  density?: TableVariantProps["density"];
  /**
   * Applies alternating subtle background striping to body rows.
   * @default false
   */
  striped?: boolean;
  /**
   * Renders vertical borders between columns.
   * @default false
   */
  bordered?: boolean;
  /**
   * Pins the table header to the top edge of its scroll container.
   * @default false
   */
  stickyHeader?: boolean;
  /**
   * Custom class name for the `<table>` element.
   */
  className?: string;
}

export type TableProps = Omit<ComponentProps<"table">, keyof TableOwnProps> & TableOwnProps;

export const Table = ({
  bordered,
  className,
  density,
  stickyHeader,
  striped,
  ...props
}: TableProps) => (
  <table
    className={cn(tableVariants({ bordered, density, stickyHeader, striped }), className)}
    data-bordered={bordered ? "" : undefined}
    data-density={density ?? "default"}
    data-slot="table"
    data-sticky-header={stickyHeader ? "" : undefined}
    data-striped={striped ? "" : undefined}
    {...props}
  />
);
Table.displayName = "Table";

export type TableHeaderProps = ComponentProps<"thead">;

export const TableHeader = ({ className, ...props }: TableHeaderProps) => (
  <thead className={cn("bg-muted", className)} data-slot="table-header" {...props} />
);
TableHeader.displayName = "TableHeader";

export type TableBodyProps = ComponentProps<"tbody">;

export const TableBody = ({ className, ...props }: TableBodyProps) => (
  <tbody
    className={cn("[&>tr:last-child>td[data-slot=table-cell]]:border-b-0", className)}
    data-slot="table-body"
    {...props}
  />
);
TableBody.displayName = "TableBody";

export type TableFooterProps = ComponentProps<"tfoot">;

export const TableFooter = ({ className, ...props }: TableFooterProps) => (
  <tfoot
    className={cn("border-t border-border bg-muted/60 font-medium text-foreground", className)}
    data-slot="table-footer"
    {...props}
  />
);
TableFooter.displayName = "TableFooter";

export type TableRowProps = ComponentProps<"tr">;

export const TableRow = ({ className, ...props }: TableRowProps) => (
  <tr
    className={cn(
      "group/row bg-background transition-colors duration-150 ease-out motion-reduce:transition-none",
      "hover:bg-muted/70",
      "data-selected:bg-accent/80 data-selected:hover:bg-accent",
      "data-clickable:cursor-pointer",
      className,
    )}
    data-slot="table-row"
    {...props}
  />
);
TableRow.displayName = "TableRow";

const alignClassMap = {
  center: "text-center",
  left: "text-left",
  right: "text-right",
} as const;

export interface TableHeadProps extends ComponentProps<"th"> {
  /**
   * Horizontal text alignment for the header cell.
   * @default "left"
   */
  align?: "left" | "center" | "right";
}

export const TableHead = ({ align = "left", className, ...props }: TableHeadProps) => (
  <th
    className={cn(
      "relative border-b border-border bg-muted align-middle font-medium whitespace-nowrap text-muted-foreground select-none",
      alignClassMap[align],
      className,
    )}
    data-slot="table-head"
    scope="col"
    {...props}
  />
);
TableHead.displayName = "TableHead";

export interface TableCellProps extends ComponentProps<"td"> {
  /**
   * Horizontal text alignment for the body cell.
   * @default "left"
   */
  align?: "left" | "center" | "right";
}

export const TableCell = ({ align = "left", className, ...props }: TableCellProps) => (
  <td
    className={cn(
      "border-b border-border bg-inherit align-middle text-foreground",
      "data-pinned:bg-background group-hover/row:data-pinned:bg-muted group-data-selected/row:data-pinned:bg-accent",
      alignClassMap[align],
      className,
    )}
    data-slot="table-cell"
    {...props}
  />
);
TableCell.displayName = "TableCell";

export type TableCaptionProps = ComponentProps<"caption">;

export const TableCaption = ({ className, ...props }: TableCaptionProps) => (
  <caption
    className={cn("mt-3 text-xs text-muted-foreground", className)}
    data-slot="table-caption"
    {...props}
  />
);
TableCaption.displayName = "TableCaption";
