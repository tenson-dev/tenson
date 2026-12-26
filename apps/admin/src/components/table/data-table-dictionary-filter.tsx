import { DataTableFacetedFilter } from "@tenson/ui/blocks/data-table";

import { useDict } from "../../lib/table/dict";

interface DataTableDictionaryFilterProps {
  code: string;
  columnId: string;
  title: string;
}

export function DataTableDictionaryFilter({
  code,
  columnId,
  title,
}: DataTableDictionaryFilterProps) {
  const { items, isLoading } = useDict(code);

  return (
    <DataTableFacetedFilter
      columnId={columnId}
      disabled={isLoading && items.length === 0}
      options={items}
      selectionMode="single"
      showCounts={false}
      title={title}
    />
  );
}
