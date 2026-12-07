import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { SessionRevokedPayload } from "@workspace/shared";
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
import { useEffect, useState } from "react";

import { openControlledDownloadUrl } from "../lib/file-transfer";
import { AUTHZ_QUERY_KEY, INVALIDATE_SCOPES, invalidateQueryScope } from "../lib/query-keys";
import { createRealtimeSubscription } from "../lib/realtime";

export interface RealtimeProviderProps {
  sessionId: string;
}

/**
 * Mounts a single authenticated SSE subscription for the active dashboard layout.
 * Handles `session.revoked` forced-logout dialogs, `notice.published` live unread badge updates,
 * and `export.completed` download notifications.
 */
export function RealtimeProvider({ sessionId }: RealtimeProviderProps) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [revoked, setRevoked] = useState<SessionRevokedPayload | null>(null);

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
        onNoticePublished: (payload) => {
          void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.notices);
          toast.info(`新公告发布：${payload.title}`);
        },
        onExportCompleted: (payload) => {
          void invalidateQueryScope(queryClient, INVALIDATE_SCOPES.exports);
          toast.success(`导出任务「${payload.fileName}」已完成`, {
            action: {
              label: "下载",
              onAction: () => {
                openControlledDownloadUrl(payload.downloadUrl);
              },
            },
          });
        },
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
          <DialogTitle>当前会话已下线</DialogTitle>
          <DialogDescription>
            {revoked?.message ?? "您的当前会话已被管理员强制下线，请重新登录。"}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            onClick={() => {
              void handleBackToLogin();
            }}
            type="button"
          >
            前往登录页
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
