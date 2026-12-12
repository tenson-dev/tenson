import { Notification02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { DICT_CODES } from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../lib/api";
import { useAdminDateTime } from "../lib/date";
import { DictTag } from "./dict-tag";
import { NoticeInboxDetailDialog } from "./notice-inbox-reader";
import { preloadNoticePreview } from "./notice-preview-dialog";
import { QueryErrorAlert } from "./query-error-alert";

export function HeaderNoticeBell() {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("notice");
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

  const unreadCount = inboxQuery.data?.unreadCount ?? 0;
  const items = inboxQuery.data?.items ?? [];

  return (
    <>
      <Button
        aria-label={unreadCount > 0 ? t("titleWithUnread", { count: unreadCount }) : t("title")}
        className="relative"
        onClick={() => setSheetOpen(true)}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <HugeiconsIcon aria-hidden className="size-4" icon={Notification02Icon} strokeWidth={2} />
        {unreadCount > 0 ? (
          <span
            className="pointer-events-none absolute top-0 right-0 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-destructive px-1 text-[9px] leading-none font-semibold text-white tabular-nums ring-2 ring-card"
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
              <SheetTitle>{t("title")}</SheetTitle>
              <DictBadge variant={unreadCount > 0 ? "warning" : "secondary"}>
                {unreadCount > 0 ? t("unreadCount", { count: unreadCount }) : t("allRead")}
              </DictBadge>
            </div>
            <SheetDescription>{t("description")}</SheetDescription>
          </SheetHeader>

          <div className="space-y-2 p-4">
            {inboxQuery.isPending ? (
              <div className="space-y-2">
                <div className="h-16 animate-pulse rounded-lg bg-muted" />
                <div className="h-16 animate-pulse rounded-lg bg-muted" />
              </div>
            ) : inboxQuery.isError ? (
              <QueryErrorAlert
                className="px-3 py-2.5 text-sm"
                message={t("loadFailed")}
                onRetry={() => void inboxQuery.refetch()}
              />
            ) : items.length === 0 ? (
              <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                {t("empty")}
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
                  onFocus={preloadNoticePreview}
                  onPointerEnter={preloadNoticePreview}
                  type="button"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {!item.isRead ? (
                        <span
                          aria-label={t("unread")}
                          className="inline-block size-2 shrink-0 rounded-full bg-amber-500"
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
                    {item.publishedAt ? formatDateTime(item.publishedAt) : t("noRecord")}
                  </div>
                </button>
              ))
            )}
          </div>
        </SheetContent>
      </Sheet>

      <NoticeInboxDetailDialog
        noticeId={activeNoticeId}
        onOpenChange={setPreviewOpen}
        open={previewOpen}
      />
    </>
  );
}
