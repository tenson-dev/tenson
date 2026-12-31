import { useRouter } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@tenson/ui/components/dialog";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api/api-action";
import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { sanitizeRedirectTarget } from "../../lib/auth/redirect";
import { useAdminDateTime } from "../../lib/i18n/date";
import { QueryErrorAlert } from "../feedback/query-error-alert";

export const notificationPanelClass =
  "[--muted-foreground:color-mix(in_oklab,var(--foreground)_65%,var(--background))] [--ring:var(--foreground)] [&_:focus-visible]:ring-foreground [&_[role=alert]]:text-red-700 dark:[&_[role=alert]]:text-red-400";

export type NotificationItem = ApiComponents["schemas"]["NotificationItem"];
export const notificationLabel = (item: NotificationItem) => `${item.title} (#${item.id})`;

const variants = {
  info: "info",
  warning: "warning",
  error: "destructive",
  critical: "destructive",
} as const;
export function NotificationSeverityBadge({
  severity,
}: {
  severity: NotificationItem["severity"];
}) {
  const t = useTranslations("notification");
  return (
    <DictBadge
      variant={variants[severity]}
      className={cn(
        severity === "critical" && "font-bold ring-1 ring-current",
        severity === "warning" && "text-amber-800",
        severity === "info" && "text-sky-800",
      )}
    >
      {t(severity)}
    </DictBadge>
  );
}

export function useNotificationReader(readOnly: boolean, onNavigate?: () => void) {
  const router = useRouter();
  const status = useTranslations("notice");
  const action = useApiAction();
  const markRead = (id: string) =>
    action.run((api) => api.POST("/api/notifications/{id}/read", { params: { path: { id } } }), {
      fallbackError: status("readFailed"),
      invalidateKeys: INVALIDATE_SCOPES.notifications,
    });
  const [id, setId] = useState<string>();
  return {
    async open(item: NotificationItem) {
      if (!item.actionUrl) return setId(item.id);
      const href = sanitizeRedirectTarget(item.actionUrl, "");
      if (!href) return;
      if (!readOnly && !item.readAt && !(await markRead(item.id))) return;
      onNavigate?.();
      await router.navigate({ href });
    },
    dialog: id && (
      <NotificationDetailDialog
        id={id}
        onClose={() => setId(undefined)}
        markRead={readOnly ? undefined : () => void markRead(id)}
        pending={action.pending}
      />
    ),
  };
}

function NotificationDetailDialog({
  id,
  onClose,
  markRead,
  pending,
}: {
  id: string;
  onClose: () => void;
  markRead?: () => void;
  pending: boolean;
}) {
  const t = useTranslations("notification");
  const status = useTranslations("notice");
  const formatDate = useAdminDateTime();
  const query = $api.useQuery("get", "/api/notifications/{id}", { params: { path: { id } } });
  const item = query.data;
  return (
    <Dialog
      defaultOpen
      onOpenChangeComplete={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className={cn(notificationPanelClass, "flex max-h-dvh flex-col")}>
        <DialogHeader className="pr-8">
          <DialogTitle className="wrap-anywhere">{item?.title ?? t("details")}</DialogTitle>
          {item && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <NotificationSeverityBadge severity={item.severity} />
              <span>{item.readAt ? status("read") : status("unread")}</span>
              <time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time>
            </div>
          )}
        </DialogHeader>
        <ScrollArea className="min-h-0">
          {query.isError ? (
            <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />
          ) : query.isPending ? (
            <Skeleton className="h-16" />
          ) : (
            <p className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
              {query.data.body}
            </p>
          )}
        </ScrollArea>
        {markRead && item && !item.readAt && (
          <DialogFooter>
            <Button type="button" disabled={pending} onClick={markRead}>
              {status("markAsRead")}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function NotificationList({
  items,
  onNavigate,
  readOnly,
}: {
  items: NotificationItem[];
  onNavigate?: () => void;
  readOnly: boolean;
}) {
  const t = useTranslations("notice");
  const formatDate = useAdminDateTime();
  const reader = useNotificationReader(readOnly, onNavigate);
  return (
    <>
      <ul className="divide-y divide-border/70">
        {items.map((item) => (
          <li key={item.id}>
            <Button
              variant="ghost"
              size={null}
              type="button"
              className="flex w-full flex-col items-stretch gap-1.5 p-3 text-start whitespace-normal"
              aria-label={notificationLabel(item)}
              onClick={() => void reader.open(item)}
            >
              <span className="line-clamp-2 wrap-anywhere">{item.title}</span>
              <span className="flex flex-wrap items-center gap-2 text-xs font-normal text-muted-foreground">
                <NotificationSeverityBadge severity={item.severity} />
                <span className={item.readAt ? undefined : "font-medium text-foreground"}>
                  {item.readAt ? t("read") : t("unread")}
                </span>
                <time className="ms-auto" dateTime={item.createdAt}>
                  {formatDate(item.createdAt)}
                </time>
              </span>
            </Button>
          </li>
        ))}
      </ul>
      {reader.dialog}
    </>
  );
}
