import { Notification02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { DICT_CODES } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { useState } from "react";

import { $api } from "../lib/api";
import { useApiAction } from "../lib/api-action";
import { formatDateTime } from "../lib/date";
import { DictTag } from "./dict-tag";
import { NOTICE_INVALIDATE_KEYS, NoticePreviewDialog } from "./system/notice-modals";

export function HeaderNoticeBell() {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [activeNoticeId, setActiveNoticeId] = useState<number | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  const inboxQuery = $api.useQuery(
    "get",
    "/api/notices/inbox",
    {
      params: {
        query: {
          page: 1,
          pageSize: sheetOpen ? 10 : 1,
        },
      },
    },
    {
      staleTime: 5 * 60_000,
    },
  );

  const detailQuery = $api.useQuery(
    "get",
    "/api/notices/inbox/{id}",
    {
      params: { path: { id: activeNoticeId ?? 0 } },
    },
    {
      enabled: previewOpen && activeNoticeId !== null,
    },
  );

  const markReadAction = useApiAction();

  const unreadCount = inboxQuery.data?.unreadCount ?? 0;
  const items = inboxQuery.data?.items ?? [];

  const handleMarkRead = async (noticeId: number) => {
    await markReadAction.run(
      (api) =>
        api.POST("/api/notices/inbox/{id}/read", {
          params: { path: { id: noticeId } },
        }),
      {
        fallbackError: "标记已读失败",
        successMessage: "已标记为已读",
        invalidateKeys: NOTICE_INVALIDATE_KEYS,
      },
    );
  };

  return (
    <>
      <Button
        aria-label={unreadCount > 0 ? `通知公告（${unreadCount} 条未读）` : "通知公告"}
        className="relative"
        onClick={() => setSheetOpen(true)}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <HugeiconsIcon className="size-4" icon={Notification02Icon} strokeWidth={2} />
        {unreadCount > 0 ? (
          <span
            className="text-destructive-foreground absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-none font-semibold"
            data-testid="notice-unread-badge"
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        ) : null}
      </Button>

      <Sheet onOpenChange={setSheetOpen} open={sheetOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-md" side="right">
          <SheetHeader className="border-b border-border/70 pb-4">
            <div className="flex items-center gap-2">
              <SheetTitle>通知公告</SheetTitle>
              <DictBadge variant={unreadCount > 0 ? "warning" : "secondary"}>
                {unreadCount > 0 ? `${unreadCount} 条未读` : "全部已读"}
              </DictBadge>
            </div>
            <SheetDescription>
              管理员发布新公告后将通过 SSE 实时推送并自动点亮未读提醒。
            </SheetDescription>
          </SheetHeader>

          <div className="space-y-2 p-4">
            {inboxQuery.isPending ? (
              <div className="space-y-2">
                <div className="h-16 animate-pulse rounded-lg bg-muted" />
                <div className="h-16 animate-pulse rounded-lg bg-muted" />
              </div>
            ) : items.length === 0 ? (
              <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                暂无已发布的通知公告
              </div>
            ) : (
              items.map((item) => (
                <button
                  className="w-full rounded-lg border border-border/70 p-3 text-left transition-colors hover:bg-muted/50"
                  key={item.id}
                  onClick={() => {
                    setActiveNoticeId(item.id);
                    setPreviewOpen(true);
                  }}
                  type="button"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {!item.isRead ? (
                        <span
                          aria-label="未读"
                          className="inline-block size-2 shrink-0 rounded-full bg-destructive"
                        />
                      ) : null}
                      <span className="line-clamp-1 text-sm font-medium text-foreground">
                        {item.title}
                      </span>
                    </div>
                    <DictTag code={DICT_CODES.NOTICE_TYPE} value={item.noticeType} />
                  </div>
                  {item.excerpt ? (
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                      {item.excerpt}
                    </p>
                  ) : null}
                  <div className="mt-1.5 text-[11px] text-muted-foreground">
                    {formatDateTime(item.publishedAt)}
                  </div>
                </button>
              ))
            )}
          </div>
        </SheetContent>
      </Sheet>

      {activeNoticeId !== null ? (
        <NoticePreviewDialog
          error={detailQuery.isError}
          loading={detailQuery.isPending}
          markingRead={markReadAction.pending}
          notice={detailQuery.data ?? null}
          onMarkRead={() => void handleMarkRead(activeNoticeId)}
          onOpenChange={setPreviewOpen}
          onRetry={() => void detailQuery.refetch()}
          open={previewOpen}
        />
      ) : null}
    </>
  );
}
