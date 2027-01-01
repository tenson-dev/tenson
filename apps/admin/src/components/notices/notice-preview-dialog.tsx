import { lazyRouteComponent } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { DICT_CODES, NOTICE_STATUSES } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@tenson/ui/components/dialog";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { Suspense } from "react";
import { useTranslations } from "use-intl";

import { useAdminDateTime } from "../../lib/i18n/date";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { DictTag } from "../table/dict-tag";
import { NoticeStatusBadge } from "./notice-status-badge";

// 顶栏与工作台共用预览。只读入口不依赖公告表单，打开正文时才需要富文本渲染器。
const RichTextViewer = lazyRouteComponent(
  () => import("@tenson/ui/blocks/rich-text-editor"),
  "RichTextViewer",
);

export function preloadNoticePreview() {
  void RichTextViewer.preload?.();
}

type NoticePreviewPayload =
  | ApiComponents["schemas"]["NoticeItem"]
  | ApiComponents["schemas"]["NoticeInboxDetail"];

export function NoticeInboxAttribution({
  notice,
}: {
  notice: Pick<
    ApiComponents["schemas"]["NoticeInboxItem"],
    "publishedByName" | "publishedByArchived" | "publishedAt"
  >;
}) {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("notice");
  const noRecord = t("noRecord");
  return (
    <>
      {notice.publishedByName ?? noRecord}
      {notice.publishedByArchived ? (
        <>
          {" "}
          <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
        </>
      ) : null}
      {" · "}
      {notice.publishedAt ? formatDateTime(notice.publishedAt) : noRecord}
    </>
  );
}

export function NoticeAttribution({ notice }: { notice: NoticePreviewPayload }) {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("notice");
  const admin = "status" in notice ? notice : null;
  const noRecord = t("noRecord");
  return (
    <span className="grid gap-1 text-xs tabular-nums">
      {admin ? (
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex flex-wrap items-center gap-1">
            <span>{t("createdBy", { name: admin.createdByName ?? noRecord })}</span>
            {admin.createdByArchived ? (
              <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
            ) : null}
          </span>
          <span>{t("createdAt", { date: formatDateTime(admin.createdAt) })}</span>
        </span>
      ) : null}
      {admin?.status === NOTICE_STATUSES.DRAFT ? (
        t("notPublished")
      ) : (
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex flex-wrap items-center gap-1">
            <span>{t("publishedBy", { name: notice.publishedByName ?? noRecord })}</span>
            {notice.publishedByArchived ? (
              <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
            ) : null}
          </span>
          <span>
            {t("publishedAt", {
              date: notice.publishedAt ? formatDateTime(notice.publishedAt) : noRecord,
            })}
          </span>
        </span>
      )}
      {admin?.status === NOTICE_STATUSES.REVOKED ? (
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex flex-wrap items-center gap-1">
            <span>{t("revokedBy", { name: admin.revokedByName ?? noRecord })}</span>
            {admin.revokedByArchived ? (
              <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
            ) : null}
          </span>
          <span>
            {t("revokedAt", { date: admin.revokedAt ? formatDateTime(admin.revokedAt) : noRecord })}
          </span>
        </span>
      ) : null}
    </span>
  );
}

function NoticeContentSkeleton() {
  return (
    <div className="space-y-2 py-4">
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
}

export function NoticePreviewDialog({
  open,
  notice,
  loading = false,
  error = false,
  onRetry,
  onOpenChange,
  onOpenChangeComplete,
  finalFocus,
  onMarkRead,
  markingRead = false,
}: {
  open: boolean;
  notice: NoticePreviewPayload | null;
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  finalFocus?: () => HTMLElement | null;
  onMarkRead?: () => void;
  markingRead?: boolean;
}) {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("notice");
  const inbox = notice && "isRead" in notice ? notice : null;
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && markingRead) return;
        onOpenChange(next);
      }}
      onOpenChangeComplete={onOpenChangeComplete}
      open={open}
    >
      <DialogContent className="flex max-h-dvh flex-col sm:max-w-3xl" finalFocus={finalFocus}>
        <DialogHeader className="pr-8">
          <div className="flex flex-wrap items-center gap-2">
            {notice ? <DictTag code={DICT_CODES.NOTICE_TYPE} value={notice.noticeType} /> : null}
            {notice && "status" in notice ? <NoticeStatusBadge status={notice.status} /> : null}
            {inbox?.isRead === true ? (
              <DictBadge variant="secondary">{t("read")}</DictBadge>
            ) : inbox?.isRead === false ? (
              <DictBadge variant="warning">{t("unread")}</DictBadge>
            ) : null}
          </div>
          <DialogTitle className="pt-1 text-lg">{notice?.title ?? t("details")}</DialogTitle>
          <DialogDescription>
            {notice ? (
              <NoticeAttribution notice={notice} />
            ) : error ? (
              t("detailFailedDescription")
            ) : (
              t("detailLoading")
            )}
          </DialogDescription>
        </DialogHeader>

        <ScrollArea
          className="min-h-0 rounded-lg border bg-muted/10"
          viewportRender={<div className="p-4" />}
        >
          {loading ? (
            <NoticeContentSkeleton />
          ) : error ? (
            <QueryErrorAlert message={t("detailFailed")} onRetry={onRetry} />
          ) : notice ? (
            <Suspense fallback={<NoticeContentSkeleton />}>
              <RichTextViewer content={notice.content} />
            </Suspense>
          ) : null}
        </ScrollArea>
        <div className="flex shrink-0 items-center justify-between gap-2 pt-2">
          <div className="text-xs text-muted-foreground">
            {inbox?.readAt ? t("readAt", { date: formatDateTime(inbox.readAt) }) : null}
          </div>
          <div className="flex items-center gap-2">
            {onMarkRead && inbox?.isRead === false ? (
              <Button disabled={markingRead} onClick={onMarkRead} size="sm" type="button">
                {markingRead ? t("marking") : t("markAsRead")}
              </Button>
            ) : null}
            <Button
              disabled={markingRead}
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("close")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
