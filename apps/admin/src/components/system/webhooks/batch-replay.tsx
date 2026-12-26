import { Alert02Icon, Cancel01Icon, CheckmarkCircle02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@tenson/api-client";
import { useDataTable } from "@tenson/ui/blocks/data-table";
import { Button } from "@tenson/ui/components/button";
import { Label } from "@tenson/ui/components/label";
import { Switch } from "@tenson/ui/components/switch";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { FormDialog } from "../../form/form-dialog";

type BatchRequest = ApiComponents["schemas"]["WebhookBatchReplayRequest"];

export type ReplayFilters = Extract<BatchRequest, { filters: unknown }>["filters"];

export type ReplayResult = ApiComponents["schemas"]["WebhookBatchReplayResponse"];

export const REPLAY_LIMIT = 500;

export function ReplayMatchingButton({
  disabled,
  onClick,
}: {
  disabled: boolean;
  onClick: () => void;
}) {
  const t = useTranslations("operations");
  const { table } = useDataTable();
  return (
    <table.Subscribe source={table.atoms.rowSelection}>
      {() =>
        table.getSelectedRowIds().length ? null : (
          <Button size="sm" variant="outline" disabled={disabled} onClick={onClick}>
            {t("webhooksReplayMatching")}
          </Button>
        )
      }
    </table.Subscribe>
  );
}

export function ReplayMatchingDialog({
  filters,
  onClose,
  onResult,
}: {
  filters: ReplayFilters;
  onClose: () => void;
  onResult: (result: ReplayResult) => void;
}) {
  const t = useTranslations("operations");
  const action = useApiAction();
  const [excludeAlreadyReplayed, setExcludeAlreadyReplayed] = useState(true);
  const body = { filters, excludeAlreadyReplayed };
  // 预览不写入投递。按筛选条件和开关隔离请求，切换时不能用上一份结果确认。
  const preview = $api.useQuery(
    "post",
    "/api/webhooks/deliveries/batch-replay",
    { body: { ...body, dryRun: true } },
    { gcTime: 0, retry: false, refetchOnWindowFocus: false },
  );
  const summary = preview.isSuccess && !preview.isFetching ? preview.data : undefined;
  const overLimit = summary && summary.matched > REPLAY_LIMIT;
  const canSubmit =
    summary &&
    !overLimit &&
    summary.matched > summary.skippedDisabled + summary.skippedAlreadyReplayed;

  return (
    <FormDialog
      open
      title={t("webhooksReplayMatching")}
      description={t("webhooksReplayScope", {
        status: t(
          filters.status === "failed" ? "webhooksStatusFailed" : "webhooksStatusDeadLetter",
        ),
      })}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      submitLabel={t("webhooksConfirmReplay")}
      submitDisabled={!canSubmit}
      pending={action.pending}
      onSubmit={async () => {
        const ok = await action.run(
          (api) =>
            api.POST("/api/webhooks/deliveries/batch-replay", { body: { ...body, dryRun: false } }),
          {
            fallbackError: t("webhooksDeliveriesReplayFailed"),
            invalidateKeys: INVALIDATE_SCOPES.webhooks,
            onSuccess: (result) => {
              if (result) onResult(result);
            },
          },
        );
        if (ok) onClose();
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="webhook-exclude-replayed">{t("webhooksExcludeReplayed")}</Label>
        <Switch
          id="webhook-exclude-replayed"
          checked={excludeAlreadyReplayed}
          disabled={action.pending}
          onCheckedChange={setExcludeAlreadyReplayed}
        />
      </div>
      {preview.isError ? (
        <QueryErrorAlert
          message={t("webhooksPreviewFailed")}
          onRetry={() => void preview.refetch()}
        />
      ) : (
        <output className="block text-sm">
          {summary ? t("webhooksReplayPreview", summary) : t("loadingDetails")}
        </output>
      )}
      {overLimit && (
        <p role="alert" className="text-sm text-destructive">
          {t("webhooksReplayLimit", { limit: REPLAY_LIMIT })}
        </p>
      )}
    </FormDialog>
  );
}

export function ReplayResultBanner({
  result,
  onDismiss,
}: {
  result: ReplayResult;
  onDismiss: () => void;
}) {
  const t = useTranslations("operations");
  const skipped = result.skippedDisabled + result.skippedAlreadyReplayed > 0;
  return (
    <output className="mb-3 flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
      <HugeiconsIcon
        aria-hidden
        icon={skipped ? Alert02Icon : CheckmarkCircle02Icon}
        className={
          skipped
            ? "size-4 shrink-0 text-amber-600 dark:text-amber-400"
            : "size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
        }
      />
      <span className="flex-1">{t("webhooksReplayResult", result)}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={t("webhooksDismissResult")}
        onClick={onDismiss}
      >
        <HugeiconsIcon aria-hidden icon={Cancel01Icon} className="size-3.5" />
      </Button>
    </output>
  );
}
