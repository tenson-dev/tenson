import { Notification02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useRouter } from "@tanstack/react-router";
import { Button, buttonVariants } from "@tenson/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetFooter,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@tenson/ui/components/tabs";
import { cn } from "@tenson/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { PersonalApprovalSheet, usePendingApprovals } from "../agent/approvals/approval-review";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { NoticeInbox } from "../notices/notice-inbox";
import { NotificationInbox } from "../notifications/notification-inbox";
import { notificationPanelClass } from "../notifications/notification-reader";

export function HeaderNotificationCenter({
  approvalsEnabled = true,
  readOnly = false,
}: {
  approvalsEnabled?: boolean;
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [sheetOpen, setSheetOpen] = useState(false);
  const automation = useTranslations("agent.automations");
  const [reviewId, setReviewId] = useState<string>();
  const pending = usePendingApprovals(approvalsEnabled, sheetOpen);
  const review =
    approvalsEnabled && pending.data?.items.find((item) => item.interruptId === reviewId);
  const approvals = approvalsEnabled ? pending.data : undefined;
  const center = useTranslations("notification");
  const [tab, setTab] = useState<string | null>(null);
  const notifications = $api.useQuery("get", "/api/notifications", {
    params: { query: { page: 1, pageSize: 1 } },
  });

  const notices = $api.useQuery("get", "/api/notices/inbox", {
    params: { query: { page: 1, pageSize: 1 } },
  });
  const unreadCount =
    (notices.data?.unreadCount ?? 0) +
    (approvals?.total ?? 0) +
    (notifications.data?.unreadCount ?? 0);

  return (
    <>
      <Button
        aria-label={unreadCount > 0 ? center("pending", { count: unreadCount }) : center("title")}
        className="relative focus-visible:ring-foreground"
        onClick={() => {
          setTab(null);
          setSheetOpen(true);
        }}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <HugeiconsIcon aria-hidden className="size-4" icon={Notification02Icon} strokeWidth={2} />
        {unreadCount > 0 ? (
          <span
            className="pointer-events-none absolute top-0 right-0 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-destructive px-1 text-[9px] leading-none font-semibold text-white tabular-nums ring-2 ring-card dark:bg-red-700"
            data-testid="notice-unread-badge"
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        ) : null}
      </Button>

      <Sheet onOpenChange={setSheetOpen} open={sheetOpen}>
        <SheetContent
          className={cn(
            notificationPanelClass,
            "data-[side=right]:w-full data-[side=right]:sm:max-w-md",
          )}
          side="right"
        >
          <SheetHeader>
            <SheetTitle>{center("title")}</SheetTitle>
          </SheetHeader>
          <Tabs
            className="min-h-0 flex-1 pt-3"
            value={tab ?? (approvals?.total ? "approvals" : "notifications")}
            onValueChange={setTab}
          >
            <TabsList className="mx-4 w-auto shrink-0" aria-label={center("tabs")} variant="line">
              {approvalsEnabled && (
                <TabsTrigger className="px-1" value="approvals">
                  {center("approvals")}
                </TabsTrigger>
              )}
              <TabsTrigger className="px-1" value="notifications">
                {center("notifications")}
              </TabsTrigger>
              <TabsTrigger className="px-1" value="notices">
                {center("notices")}
              </TabsTrigger>
            </TabsList>
            <SheetBody className="px-4 py-2">
              {approvalsEnabled && (
                <TabsContent value="approvals" className="space-y-2">
                  {pending.isError ? (
                    <QueryErrorAlert
                      message={center("loadFailed")}
                      onRetry={() => void pending.refetch()}
                    />
                  ) : approvals?.total === 0 ? (
                    <p className="p-6 text-center text-muted-foreground">{center("noApprovals")}</p>
                  ) : (
                    approvals?.items.map((item, index) => {
                      const label =
                        item.toolName === "createMyAutomation"
                          ? automation("create")
                          : item.toolName === "updateMyAutomationStatus"
                            ? automation("reviewStatus")
                            : item.toolName;
                      return (
                        <Button
                          variant={null}
                          size={null}
                          aria-label={`${automation("review")} ${label} · ${item.agentId} #${index + 1}`}
                          key={item.interruptId}
                          type="button"
                          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-start text-sm transition-colors hover:bg-amber-500/10"
                          onClick={() => {
                            setSheetOpen(false);
                            if (item.automationId) setReviewId(item.interruptId);
                            else
                              void router.navigate({
                                to: "/agent/chat",
                                search: { agentId: item.agentId, threadId: item.threadId },
                              });
                          }}
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-foreground">{label}</p>
                            <p className="truncate text-xs text-muted-foreground">{item.agentId}</p>
                          </div>
                          <span className="shrink-0 text-xs font-medium text-amber-800 dark:text-amber-300">
                            {automation("review")}
                          </span>
                        </Button>
                      );
                    })
                  )}
                </TabsContent>
              )}
              <TabsContent value="notifications">
                <NotificationInbox
                  readOnly={readOnly}
                  availableGroups={notifications.data?.groups ?? []}
                  onNavigate={() => setSheetOpen(false)}
                />
              </TabsContent>
              <TabsContent value="notices">
                <NoticeInbox readOnly={readOnly} onNavigate={() => setSheetOpen(false)} />
              </TabsContent>
            </SheetBody>
          </Tabs>
          <SheetFooter>
            <Link
              to="/notifications"
              className={buttonVariants({ variant: "outline" })}
              onClick={() => setSheetOpen(false)}
            >
              {center("viewAll")}
            </Link>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {review && <PersonalApprovalSheet item={review} close={() => setReviewId(undefined)} />}
    </>
  );
}
