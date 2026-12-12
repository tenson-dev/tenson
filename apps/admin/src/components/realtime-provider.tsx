import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  type ExportCompletedPayload,
  formatSessionRevocationMessage,
  type NoticePublishedPayload,
  REALTIME_EVENT_TYPES,
  type SessionRevokedPayload,
} from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { toast } from "@workspace/ui/components/toast";
import { useEffect, useEffectEvent, useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../lib/api";
import { openControlledDownloadUrl } from "../lib/file-transfer";
import { AUTHZ_QUERY_KEY, INVALIDATE_SCOPES, invalidateQueryScope } from "../lib/query-keys";
import { createRealtimeSubscription } from "../lib/realtime";

export interface RealtimeProviderProps {
  sessionId: string;
}

/**
 * Mounts a single authenticated SSE subscription for the active dashboard layout.
 * Handles `session.revoked` forced-logout dialogs, `notice.published` and Notice withdrawal updates,
 * and `export.completed` download notifications.
 */
export function RealtimeProvider({ sessionId }: RealtimeProviderProps) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [revoked, setRevoked] = useState<SessionRevokedPayload | null>(null);
  const t = useTranslations();

  // Keep the subscription open across Locale changes. Event handlers use the current catalog.
  const onNoticePublished = useEffectEvent((payload: NoticePublishedPayload) => {
    void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.notices);
    toast.info(t("notice.publishedToast", { title: payload.title }));
  });
  const onExportCompleted = useEffectEvent((payload: ExportCompletedPayload) => {
    void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.exports);
    toast.success(t("exports.completedNotification", { fileName: payload.fileName }), {
      action: {
        label: t("transfer.download"),
        onAction: () => {
          openControlledDownloadUrl(payload.downloadUrl, t("transfer.popupBlocked"));
        },
      },
    });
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
        onSessionRevoked: (payload) => {
          // Cancel in-flight queries without clearing active cache observers so AuthzProvider does
          // not trigger a 401 redirect that unmounts the forced-logout dialog before the user reads it.
          void queryClient.cancelQueries();
          setRevoked(payload);
        },
        onNoticePublished: (payload) => onNoticePublished(payload),
        onNoticeRevoked: ({ noticeId }) => {
          // Close the matching reader and discard its cached body before refreshing the lists.
          window.dispatchEvent(
            new CustomEvent(REALTIME_EVENT_TYPES.NOTICE_REVOKED, { detail: noticeId }),
          );
          queryClient.removeQueries({
            queryKey: $api.queryOptions("get", "/api/notices/inbox/{id}", {
              params: { path: { id: noticeId } },
            }).queryKey,
          });
          void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.notices);
        },
        onExportCompleted: (payload) => onExportCompleted(payload),
      },
    });

    return () => {
      subscription.close();
    };
  }, [queryClient, sessionId]);

  const handleBackToLogin = async () => {
    setRevoked(null);
    queryClient.clear();
    await router.navigate({ to: "/login", replace: true });
  };

  return (
    <Dialog open={revoked !== null}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t("realtime.revokedTitle")}</DialogTitle>
          <DialogDescription>
            {revoked ? formatSessionRevocationMessage(revoked, t) : null}
          </DialogDescription>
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
  );
}
