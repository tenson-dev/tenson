import { Notification02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import type { NoticePublication } from "../../lib/notices/inbox";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { NoticeInboxDetailDialog } from "../notices/notice-inbox-reader";
import { NoticeInboxAttribution, preloadNoticePreview } from "../notices/notice-preview-dialog";
import { NotificationList, notificationPanelClass } from "../notifications/notification-reader";

export function UnreadSummaryCard({ readOnly = false }: { readOnly?: boolean }) {
  const t = useTranslations("notification");
  const notice = useTranslations("notice");
  const [publication, setPublication] = useState<NoticePublication | null>(null);
  const params = { query: { page: 1, pageSize: 3, unreadOnly: "true" as const } };
  const notifications = $api.useQuery("get", "/api/notifications", { params });
  const notices = $api.useQuery("get", "/api/notices/inbox", { params });
  const count = (notifications.data?.unreadCount ?? 0) + (notices.data?.unreadCount ?? 0);

  return (
    <section
      className={cn(notificationPanelClass, "space-y-4 rounded-xl border bg-card p-5 shadow-xs")}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/8 text-primary">
          <HugeiconsIcon aria-hidden className="size-4" icon={Notification02Icon} strokeWidth={2} />
        </span>
        <h2 className="text-base font-semibold tracking-tight">{t("summary")}</h2>
        {notifications.data && notices.data && (
          <DictBadge
            className={count ? "text-amber-800" : undefined}
            variant={count ? "warning" : "secondary"}
          >
            {count ? notice("unreadCount", { count }) : notice("allRead")}
          </DictBadge>
        )}
      </div>
      {notifications.isError || notices.isError ? (
        <QueryErrorAlert
          message={t("loadFailed")}
          onRetry={() => {
            void notices.refetch();
            void notifications.refetch();
          }}
        />
      ) : notifications.isPending || notices.isPending ? (
        <Skeleton className="h-16" />
      ) : count === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t("emptySummary")}</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 [&>:only-child]:col-span-full">
          {notifications.data.items.length > 0 && (
            <div className="min-w-0">
              <h3 className="text-sm font-medium">{t("notifications")}</h3>
              <NotificationList readOnly={readOnly} items={notifications.data.items} />
            </div>
          )}
          {notices.data.items.length > 0 && (
            <div className="min-w-0">
              <h3 className="text-sm font-medium">{t("notices")}</h3>
              <ul className="divide-y divide-border/70">
                {notices.data.items.map((item) => (
                  <li key={item.id}>
                    <Button
                      type="button"
                      variant="ghost"
                      size={null}
                      aria-label={`${item.title} (#${item.id})`}
                      className="flex w-full flex-col items-stretch gap-1.5 p-3 text-start whitespace-normal"
                      onFocus={preloadNoticePreview}
                      onPointerEnter={preloadNoticePreview}
                      onClick={() => setPublication(item)}
                    >
                      <span className="line-clamp-2 wrap-anywhere">{item.title}</span>
                      <span className="line-clamp-1 text-xs font-normal text-muted-foreground">
                        <NoticeInboxAttribution notice={item} />
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {publication && (
        <NoticeInboxDetailDialog
          readOnly={readOnly}
          publication={publication}
          onClose={() => setPublication(null)}
        />
      )}
    </section>
  );
}
