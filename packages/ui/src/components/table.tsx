"use client";

import {
  Table as TablePrimitive,
  TableBody,
  type TableBodyProps,
  TableCaption,
  type TableCaptionProps,
  TableCell,
  type TableCellProps,
  TableFooter,
  type TableFooterProps,
  TableHead,
  type TableHeadProps,
  TableHeader,
  type TableHeaderProps,
  type TableOwnProps,
  type TableProps,
  TableRow,
  type TableRowProps,
  tableVariants,
} from "../blocks/data-table/table-primitives";

function Table(props: TableProps) {
  return (
    <div data-slot="table-container" className="relative w-full overflow-x-auto">
      <TablePrimitive {...props} />
    </div>
  );
}
Table.displayName = "Table";

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
  tableVariants,
  type TableOwnProps,
  type TableProps,
  type TableHeaderProps,
  type TableBodyProps,
  type TableFooterProps,
  type TableHeadProps,
  type TableRowProps,
  type TableCellProps,
  type TableCaptionProps,
};
