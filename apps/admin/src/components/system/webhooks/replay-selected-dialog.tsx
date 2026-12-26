import { useTranslations } from "use-intl";

import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import type { UseConfirmActionResult } from "../../../lib/hooks/confirm-action";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import type { ReplayResult } from "./batch-replay";

export type ReplaySelection = { deliveryIds: string[]; clearSelection: () => void };

export function ReplaySelectedDialog({
  replaySelected,
  setReplayResult,
}: {
  replaySelected: UseConfirmActionResult<ReplaySelection>;
  setReplayResult: (result: ReplayResult) => void;
}) {
  const t = useTranslations("operations");
  return (
    <ConfirmActionDialog
      controller={replaySelected}
      variant="default"
      title={t("webhooksReplaySelected")}
      description={({ deliveryIds }) =>
        t("webhooksReplaySelectedHint", { count: deliveryIds.length })
      }
      confirmText={t("webhooksConfirmReplay")}
      onConfirm={({ deliveryIds, clearSelection }, run) =>
        run(
          (api) =>
            api.POST("/api/webhooks/deliveries/batch-replay", {
              body: { deliveryIds, dryRun: false, excludeAlreadyReplayed: true },
            }),
          {
            fallbackError: t("webhooksDeliveriesReplayFailed"),
            invalidateKeys: INVALIDATE_SCOPES.webhooks,
            onSuccess: (result) => {
              if (result) setReplayResult(result);
              clearSelection();
            },
          },
        )
      }
    />
  );
}
