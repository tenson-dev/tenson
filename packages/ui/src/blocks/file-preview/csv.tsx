import { DataTable, type DataTableColumnDefList } from "@workspace/ui/blocks/data-table";
import { useEffect, useEffectEvent, useState } from "react";

import type { RendererProps } from "./controls";

export default function CsvPreview({ content, labels, onError }: RendererProps) {
  const [rows, setRows] = useState<string[][]>();
  const fail = useEffectEvent(onError);
  useEffect(() => {
    // Bundle the parser with Vite. Papa's generated worker serializes its own
    // function body, which can lose references after production minification.
    const worker = new Worker(new URL("./csv.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<string[][] | null>) => {
      if (data === null) fail();
      else setRows(data);
    };
    worker.onerror = () => fail();
    worker.postMessage(content);
    return () => worker.terminate();
  }, [content]);
  if (!rows) return <output className="m-auto">{labels.loading}</output>;
  const width = rows.reduce((count, row) => Math.max(count, row.length), 0);
  const columns: DataTableColumnDefList<string[]> = Array.from({ length: width }, (_, index) => ({
    id: String(index),
    header: String(index + 1),
    accessorFn: (row) => row[index],
    cell: ({ row }) => (
      <span className="wrap-anywhere whitespace-pre-wrap">{row.original[index]}</span>
    ),
  }));
  return (
    <div className="min-h-0 flex-1 bg-background">
      <DataTable
        data={rows}
        columns={columns}
        enableSorting={false}
        stickyHeader
        virtualized
        maxHeight="calc(100dvh - 4rem)"
      />
    </div>
  );
}
