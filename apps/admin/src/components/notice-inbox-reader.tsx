import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../lib/api-action";
import { noticeInboxDetailOptions, type NoticePublication } from "../lib/notice-inbox";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../lib/query-keys";
import { NoticePreviewDialog } from "./notice-preview-dialog";

export function useMarkNoticeRead() {
  const t = useTranslations("notice");
  const action = useApiAction();
  const queryClient = useQueryClient();

  const markRead = async ({ id, publicationNumber }: NoticePublication) => {
    const success = await action.run(
      (api) =>
        api.POST("/api/notices/inbox/{id}/read", {
          params: { path: { id } },
          body: { publicationNumber },
        }),
      {
        fallbackError: t("readFailed"),
        successMessage: t("markedRead"),
        invalidateKeys: INVALIDATE_SCOPES.notices,
      },
    );
    // Another window may have revoked or republished the Notice while this view was open.
    if (!success) await invalidateQueryScope(queryClient, INVALIDATE_SCOPES.notices);
  };

  return {
    markRead,
    pending: action.pending,
  };
}

export interface NoticeInboxDetailDialogProps {
  publication: NoticePublication;
  onClose: () => void;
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
  onClose,
  onMarkRead,
  markingRead,
}: NoticeInboxDetailDialogProps) {
  const internalMarkRead = useMarkNoticeRead();

  const detailQuery = useQuery(noticeInboxDetailOptions(publication));

  useEffect(() => {
    if (detailQuery.data === null) onClose();
  }, [detailQuery.data, onClose]);

  if (detailQuery.data === null) return null;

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
      onMarkRead={handleMarkRead}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onRetry={() => void detailQuery.refetch()}
      open
    />
  );
}
