import { Button } from "@tenson/ui/components/button";
import { useTranslations } from "use-intl";

import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { useConfirmAction } from "../../lib/hooks/confirm-action";
import { ConfirmActionDialog } from "../feedback/confirm-action-dialog";
import type { ServerTableSelection } from "../table/server-data-table";
import type { UserItem } from "./user-modals";

interface StatusChange {
  banned: boolean;
  userIds: string[];
  total: number;
}

export function UserBatchStatusActions({
  selectedRows,
  clearSelection,
  canChangeStatus,
}: ServerTableSelection<UserItem> & { canChangeStatus: (user: UserItem) => boolean }) {
  const t = useTranslations("system.users");
  const confirm = useConfirmAction<StatusChange>();
  const total = selectedRows.length;
  const enableIds: string[] = [];
  const disableIds: string[] = [];
  for (const user of selectedRows) {
    if (!canChangeStatus(user)) continue;
    (user.banned ? enableIds : disableIds).push(user.id);
  }

  return (
    <>
      <Button
        disabled={!enableIds.length || confirm.pending}
        onClick={() => confirm.request({ banned: false, userIds: enableIds, total })}
        size="sm"
        type="button"
        variant="outline"
      >
        {t("batchEnable", { count: enableIds.length })}
      </Button>
      <Button
        disabled={!disableIds.length || confirm.pending}
        onClick={() => confirm.request({ banned: true, userIds: disableIds, total })}
        size="sm"
        type="button"
        variant="destructive"
      >
        {t("batchDisable", { count: disableIds.length })}
      </Button>
      <ConfirmActionDialog
        controller={confirm}
        title={({ banned, userIds }) =>
          t(banned ? "batchDisable" : "batchEnable", { count: userIds.length })
        }
        description={(target) =>
          t(target.banned ? "batchDisableDescription" : "batchEnableDescription", {
            total: target.total,
            count: target.userIds.length,
          })
        }
        confirmText={({ banned }) => t(banned ? "disableConfirm" : "enableConfirm")}
        variant={({ banned }) => (banned ? "destructive" : "default")}
        onConfirm={({ banned, userIds }, run) =>
          run((api) => api.POST("/api/users/status", { body: { banned, userIds } }), {
            fallbackError: t("statusFailed"),
            successMessage: (data) =>
              t(banned ? "batchDisabled" : "batchEnabled", { count: data!.updatedCount }),
            invalidateKeys: INVALIDATE_SCOPES.users,
            onSuccess: clearSelection,
          })
        }
      />
    </>
  );
}
