import { lazyRouteComponent } from "@tanstack/react-router";
import { DICT_CODES, NOTICE_STATUSES, type NoticeType, type RichTextDoc } from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Suspense } from "react";
import { useTranslations } from "use-intl";

import { useAdminDateTime } from "../lib/date";
import { DictTag } from "./dict-tag";
import { QueryErrorAlert } from "./query-error-alert";

// 顶栏与工作台共用预览。只读入口不依赖公告表单，打开正文时才需要富文本渲染器。
const RichTextViewer = lazyRouteComponent(
  () => import("@workspace/ui/blocks/rich-text-editor"),
  "RichTextViewer",
);

export function preloadNoticePreview() {
  void RichTextViewer.preload?.();
}

export interface NoticePreviewPayload {
  id: number;
  title: string;
  noticeType: NoticeType;
  content: RichTextDoc;
  status?: "draft" | "published";
  publishedAt: string | null;
  createdByName: string | null;
  isRead?: boolean;
  readAt?: string | null;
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
  onMarkRead,
  markingRead = false,
}: {
  open: boolean;
  notice: NoticePreviewPayload | null;
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  onOpenChange: (open: boolean) => void;
  onMarkRead?: () => void;
  markingRead?: boolean;
}) {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("notice");
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && markingRead) return;
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent className="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-3xl">
        <DialogHeader className="shrink-0 pr-8">
          <div className="flex flex-wrap items-center gap-2">
            {notice ? <DictTag code={DICT_CODES.NOTICE_TYPE} value={notice.noticeType} /> : null}
            {notice?.status ? (
              <DictBadge
                variant={notice.status === NOTICE_STATUSES.PUBLISHED ? "success" : "secondary"}
              >
                {notice.status === NOTICE_STATUSES.PUBLISHED ? t("published") : t("draft")}
              </DictBadge>
            ) : null}
            {notice?.isRead === true ? (
              <DictBadge variant="secondary">{t("read")}</DictBadge>
            ) : notice?.isRead === false ? (
              <DictBadge variant="warning">{t("unread")}</DictBadge>
            ) : null}
          </div>
          <DialogTitle className="pt-1 text-lg">{notice?.title ?? t("details")}</DialogTitle>
          <DialogDescription>
            {notice ? (
              <span>
                {t("author", { name: notice.createdByName ?? t("system") })}
                {" · "}
                {notice.publishedAt
                  ? t("publishedAt", { date: formatDateTime(notice.publishedAt) })
                  : t("notPublished")}
              </span>
            ) : error ? (
              t("detailFailedDescription")
            ) : (
              t("detailLoading")
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border bg-muted/10 p-4">
          {loading ? (
            <NoticeContentSkeleton />
          ) : error ? (
            <QueryErrorAlert message={t("detailFailed")} onRetry={onRetry} />
          ) : notice ? (
            <Suspense fallback={<NoticeContentSkeleton />}>
              <RichTextViewer content={notice.content} />
            </Suspense>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 pt-2">
          <div className="text-xs text-muted-foreground">
            {notice?.readAt ? t("readAt", { date: formatDateTime(notice.readAt) }) : null}
          </div>
          <div className="flex items-center gap-2">
            {onMarkRead && notice && notice.isRead === false ? (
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
