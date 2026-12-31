import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api/api-action";
import { INVALIDATE_SCOPES, restartQueryScope } from "../../lib/api/query-keys";
import { noticeInboxDetailOptions, type NoticePublication } from "../../lib/notices/inbox";
import { NoticePreviewDialog } from "./notice-preview-dialog";

export function useMarkNoticeRead() {
  const t = useTranslations("notice");
  const action = useApiAction();
  const queryClient = useQueryClient();

  const markRead = async ({ id, publicationNumber }: NoticePublication) => {
    await action.run(
      (api) =>
        api.POST("/api/notices/inbox/{id}/read", {
          params: { path: { id } },
          body: { publicationNumber },
        }),
      {
        fallbackError: t("readFailed"),
        successMessage: t("markedRead"),
      },
    );
    // Another window may have revoked or republished the Notice while this view was open.
    await restartQueryScope(queryClient, INVALIDATE_SCOPES.notices);
  };

  return {
    markRead,
    pending: action.pending,
  };
}

export interface NoticeInboxDetailDialogProps {
  publication: NoticePublication;
  readOnly: boolean;
  onClose: () => void;
  finalFocus?: () => HTMLElement | null;
  /** Optional external mark-read handler when a parent shares pending state across inline row buttons. */
  onMarkRead?: (notice: NoticePublication) => Promise<void>;
  markingRead?: boolean;
}

/**
 * Self-contained Notice inbox detail modal encapsulating detail fetching, retry handling,
 * and mark-read mutation for both the top-bar bell sheet and the workbench inbox card.
 */
export function NoticeInboxDetailDialog({
  publication,
  readOnly,
  onClose,
  finalFocus,
  onMarkRead,
  markingRead,
}: NoticeInboxDetailDialogProps) {
  const internalMarkRead = useMarkNoticeRead();

  const detailQuery = useQuery(noticeInboxDetailOptions(publication));

  const [open, setOpen] = useState(true);

  const handleMarkRead = () => {
    if (detailQuery.data) {
      void (onMarkRead ?? internalMarkRead.markRead)(detailQuery.data);
    }
  };

  return (
    <NoticePreviewDialog
      error={detailQuery.isError}
      loading={detailQuery.isPending}
      markingRead={markingRead ?? internalMarkRead.pending}
      notice={detailQuery.data ?? null}
      onMarkRead={readOnly ? undefined : handleMarkRead}
      finalFocus={finalFocus}
      onOpenChange={setOpen}
      onOpenChangeComplete={(visible) => {
        if (!visible) onClose();
      }}
      onRetry={() => void detailQuery.refetch()}
      open={open && detailQuery.data !== null}
    />
  );
}
