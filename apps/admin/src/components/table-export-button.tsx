import { type ExportColumnMapping, MAX_EXPORT_SELECTED_IDS } from "@workspace/shared";
import { useDataTable } from "@workspace/ui/blocks/data-table";
import { Button } from "@workspace/ui/components/button";
import { FieldTitle } from "@workspace/ui/components/field";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";

import { FormDialog } from "./form-dialog";

type ExportRows<TId> = { kind: "filtered" } | { kind: "selected"; ids: TId[] };

interface TableExportButtonProps<TId, TMapping extends ExportColumnMapping> {
  pageColumns: TMapping;
  rows: ExportRows<TId>;
  pending: boolean;
  onExport: (request: {
    rows: ExportRows<TId>;
    columns: { kind: "standard" } | { kind: "visible"; ids: (keyof TMapping & string)[] };
  }) => Promise<unknown>;
}

export function TableExportButton<
  TId extends string | number,
  TMapping extends ExportColumnMapping,
>({ pageColumns, rows, pending, onExport }: TableExportButtonProps<TId, TMapping>) {
  const { table } = useDataTable();
  const t = useTranslations("exports");
  const label = useId();
  const limitHint = useId();
  const [kind, setKind] = useState<"standard" | "visible" | null>(null);
  const count = rows.kind === "selected" ? rows.ids.length : undefined;
  const title = count === undefined ? t("exportFiltered") : t("exportSelected", { count });
  const overLimit = count !== undefined && count > MAX_EXPORT_SELECTED_IDS;
  // 实际表头先放起始固定列，再放中间列和末尾固定列，单独读取 columnOrder 会丢失固定顺序。
  const ids = [
    ...table.getStartVisibleLeafColumns(),
    ...table.getCenterVisibleLeafColumns(),
    ...table.getEndVisibleLeafColumns(),
  ]
    .filter((column) => !column.columnDef.meta?.toolColumn)
    .map((column) => column.id)
    .filter((id): id is keyof TMapping & string => Object.hasOwn(pageColumns, id));

  return (
    <>
      <Button
        aria-describedby={overLimit ? limitHint : undefined}
        disabled={pending || overLimit || count === 0}
        onClick={() => setKind("standard")}
        size="sm"
        type="button"
        variant="outline"
      >
        {title}
      </Button>
      {overLimit ? (
        <span className="text-xs text-destructive" id={limitHint}>
          {t("selectionLimit", { maxSelectedIds: MAX_EXPORT_SELECTED_IDS })}
        </span>
      ) : null}
      {kind ? (
        <FormDialog
          isDirty={() => kind !== "standard"}
          open
          onOpenChange={(open) => {
            if (!open) setKind(null);
          }}
          title={title}
          pending={pending}
          submitLabel={t("confirmExport")}
          submitPendingLabel={t("exporting")}
          submitDisabled={overLimit || count === 0 || (kind === "visible" && !ids.length)}
          onSubmit={async () => {
            await onExport({ rows, columns: kind === "visible" ? { kind, ids } : { kind } });
            setKind(null);
          }}
        >
          <div className="space-y-2">
            <FieldTitle id={label}>{t("columns")}</FieldTitle>
            <SegmentedControl<"standard" | "visible">
              aria-labelledby={label}
              disabled={pending}
              fullWidth
              value={kind}
              onValueChange={(next) => {
                if (next) setKind(next);
              }}
            >
              <SegmentedControlIndicator />
              <SegmentedControlItem value="standard">{t("standard")}</SegmentedControlItem>
              <SegmentedControlItem disabled={!ids.length} value="visible">
                {t("visible")}
              </SegmentedControlItem>
            </SegmentedControl>
            {!ids.length ? (
              <p className="text-xs text-muted-foreground">{t("noVisibleColumns")}</p>
            ) : null}
          </div>
        </FormDialog>
      ) : null}
    </>
  );
}
