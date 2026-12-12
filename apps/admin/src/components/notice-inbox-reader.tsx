import { useQueryClient } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import { REALTIME_EVENT_TYPES } from "@workspace/shared";
import { useEffect } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../lib/api";
import { useApiAction } from "../lib/api-action";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../lib/query-keys";
import { NoticePreviewDialog } from "./notice-preview-dialog";

type NoticePublication = Pick<
  ApiComponents["schemas"]["NoticeInboxItem"],
  "id" | "publicationNumber"
>;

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
  noticeId: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Optional external mark-read handler when a parent shares pending state across inline row buttons. */
  onMarkRead?: (notice: NoticePublication) => Promise<void>;
  markingRead?: boolean;
}

/**
 * Self-contained Notice inbox detail modal encapsulating detail fetching, retry handling,
 * and mark-read mutation for both the top-bar bell sheet and the workbench inbox card.
 */
export function NoticeInboxDetailDialog({
  noticeId,
  open,
  onOpenChange,
  onMarkRead,
  markingRead,
}: NoticeInboxDetailDialogProps) {
  const internalMarkRead = useMarkNoticeRead();

  const detailQuery = $api.useQuery(
    "get",
    "/api/notices/inbox/{id}",
    {
      params: { path: { id: noticeId ?? 0 } },
    },
    {
      enabled: open && noticeId !== null,
    },
  );

  useEffect(() => {
    if (!open) return;
    const handleRevoke = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === noticeId) onOpenChange(false);
    };
    window.addEventListener(REALTIME_EVENT_TYPES.NOTICE_REVOKED, handleRevoke);
    return () => window.removeEventListener(REALTIME_EVENT_TYPES.NOTICE_REVOKED, handleRevoke);
  }, [noticeId, open, onOpenChange]);

  if (noticeId === null) {
    return null;
  }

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
      onOpenChange={onOpenChange}
      onRetry={() => void detailQuery.refetch()}
      open={open}
    />
  );
}
