import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  type ExportCompletedPayload,
  formatSessionRevocationMessage,
  type ImportCompletedPayload,
  type ImportProgressPayload,
  type NotificationCreatedPayload,
  type RealtimeEvent,
  REALTIME_EVENT_TYPES,
  type SessionRevokedPayload,
} from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tenson/ui/components/dialog";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { toast } from "@tenson/ui/components/toast";
import { useEffect, useEffectEvent, useState } from "react";
import { useTranslations } from "use-intl";

import { triggerBrowserDownload } from "../../lib/api/file-transfer";
import {
  AUTHZ_QUERY_KEY,
  INVALIDATE_SCOPES,
  invalidateQueryScope,
  restartQueryScope,
} from "../../lib/api/query-keys";
import { createRealtimeSubscription, type RealtimeConnectionState } from "../../lib/api/realtime";
import { emitImportRealtimeEvent } from "../../lib/excel/import-realtime";
import { syncNoticeInbox } from "../../lib/notices/inbox";

type NoticeEvent = Extract<
  RealtimeEvent,
  {
    type: typeof REALTIME_EVENT_TYPES.NOTICE_PUBLISHED | typeof REALTIME_EVENT_TYPES.NOTICE_REVOKED;
  }
>;

export interface RealtimeProviderProps {
  sessionId: string;
}

/**
 * Mounts a single authenticated SSE subscription for the active dashboard layout.
 * Handles `session.revoked` forced-logout dialogs, `notice.published` and Notice withdrawal updates,
 * `export.completed` download notifications, async import progress/completion events,
 * browser offline indicators, and post-reconnect reconciliation of notices, exports, and permissions.
 */
export function RealtimeProvider({ sessionId }: RealtimeProviderProps) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [revoked, setRevoked] = useState<SessionRevokedPayload | null>(null);
  const [connectionState, setConnectionState] = useState<RealtimeConnectionState>("connecting");
  const t = useTranslations();

  // Keep the subscription open across Locale changes. Event handlers use the current catalog.
  const onNoticeChange = useEffectEvent((event: NoticeEvent) => {
    void syncNoticeInbox(queryClient, event.type, event.payload);

    // 提交后的通知可能乱序。每条公告只缓存已收到的最高轮次，撤回也会阻止同轮发布再次提示。
    const { noticeId, publicationNumber } = event.payload;
    const key = ["notice-publication", noticeId];
    if (publicationNumber <= (queryClient.getQueryData<number>(key) ?? 0)) return;
    queryClient.setQueryData(key, publicationNumber);
    if (event.type === REALTIME_EVENT_TYPES.NOTICE_PUBLISHED) {
      toast.info(t("notice.publishedToast", { title: event.payload.title }));
    }
  });
  const onNotificationCreated = useEffectEvent((payload: NotificationCreatedPayload) => {
    void restartQueryScope(queryClient, INVALIDATE_SCOPES.notifications);
    if (!payload.silent) toast.info(t("notification.created", { title: payload.title }));
  });
  const onExportCompleted = useEffectEvent((payload: ExportCompletedPayload) => {
    void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.exports);
    toast.success(t("exports.completedNotification", { fileName: payload.fileName }), {
      action: {
        label: t("transfer.download"),
        onAction: () => {
          triggerBrowserDownload(payload.downloadUrl);
        },
      },
    });
  });
  const onImportProgress = useEffectEvent((payload: ImportProgressPayload) => {
    emitImportRealtimeEvent({ type: "progress", payload });
  });
  const onImportCompleted = useEffectEvent((payload: ImportCompletedPayload) => {
    emitImportRealtimeEvent({ type: "completed", payload });
    if (payload.module === "users") {
      void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.userImportHistory);
      if (payload.status === "completed")
        void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.users);
    }
  });
  const onReconnected = useEffectEvent(() => {
    void Promise.all([
      restartQueryScope(queryClient, INVALIDATE_SCOPES.notifications),
      invalidateQueryScope(queryClient, INVALIDATE_SCOPES.notices),
      invalidateQueryScope(queryClient, INVALIDATE_SCOPES.exports),
      queryClient.invalidateQueries({ queryKey: AUTHZ_QUERY_KEY }),
    ]);
  });

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const subscription = createRealtimeSubscription({
      handlers: {
        onAuthError: () => {
          void queryClient.invalidateQueries({ queryKey: AUTHZ_QUERY_KEY });
        },
        onConnectionStateChange: (nextState) => {
          setConnectionState(nextState);
        },
        onReconnected: () => {
          onReconnected();
        },
        onSessionRevoked: (payload) => {
          // Cancel in-flight queries without clearing active cache observers so AuthzProvider does
          // not trigger a 401 redirect that unmounts the forced-logout dialog before the user reads it.
          void queryClient.cancelQueries();
          setRevoked(payload);
        },
        onApprovalChanged: () =>
          void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.agentApprovals),
        onNotificationCreated: (payload) => onNotificationCreated(payload),
        // A group-wide read cannot be applied locally from the global count alone.
        onNotificationRead: () =>
          void restartQueryScope(queryClient, INVALIDATE_SCOPES.notifications),
        onNoticePublished: (payload) =>
          onNoticeChange({ type: REALTIME_EVENT_TYPES.NOTICE_PUBLISHED, payload }),
        onNoticeRevoked: (payload) =>
          onNoticeChange({ type: REALTIME_EVENT_TYPES.NOTICE_REVOKED, payload }),
        onExportCompleted: (payload) => onExportCompleted(payload),
        onImportProgress: (payload) => onImportProgress(payload),
        onImportCompleted: (payload) => onImportCompleted(payload),
      },
    });

    return () => {
      subscription.close();
    };
  }, [queryClient, sessionId]);

  const handleBackToLogin = async () => {
    setRevoked(null);
    queryClient.clear();
    await router.navigate({ to: "/login", search: {}, replace: true, ignoreBlocker: true });
  };

  return (
    <>
      {connectionState === "offline" ? (
        <output
          aria-live="polite"
          className="fixed inset-x-0 top-0 z-50 block border-b border-amber-500/30 bg-amber-500/15 px-4 py-2 text-center text-xs text-amber-950 backdrop-blur-sm dark:text-amber-100"
          data-testid="realtime-offline-banner"
        >
          <span className="font-medium">{t("realtime.offlineBannerTitle")}</span>
          <span className="ms-2 text-amber-900/90 dark:text-amber-100/90">
            {t("realtime.offlineBannerDescription")}
          </span>
        </output>
      ) : null}

      <Dialog open={revoked !== null}>
        <DialogContent className="flex max-h-dvh flex-col" showCloseButton={false}>
          <DialogHeader className="min-h-0">
            <DialogTitle>{t("realtime.revokedTitle")}</DialogTitle>
            <ScrollArea className="min-h-0">
              <DialogDescription className="wrap-anywhere">
                {revoked ? formatSessionRevocationMessage(revoked, t) : null}
              </DialogDescription>
            </ScrollArea>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={() => {
                void handleBackToLogin();
              }}
              type="button"
            >
              {t("realtime.backToLogin")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
