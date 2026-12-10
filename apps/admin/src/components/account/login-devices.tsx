import { ComputerIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";

import { $api } from "../../lib/api";
import { useConfirmAction } from "../../lib/confirm-action";
import { formatDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";

type LoginDevice = ApiComponents["schemas"]["OwnActiveSession"];

function deviceTitle(device: LoginDevice) {
  return [device.browser, device.operatingSystem].filter(Boolean).join(" · ") || "未知设备";
}

export function LoginDeviceList({
  items,
  disabled,
  requestExit,
}: {
  items: readonly LoginDevice[];
  disabled: boolean;
  requestExit: (device: LoginDevice) => void;
}) {
  return (
    <ul className="divide-y" aria-label="活跃设备">
      {items.map((device) => (
        <li
          className="flex flex-wrap items-start gap-3 py-4 first:pt-0 last:pb-0 sm:items-center"
          key={device.id}
        >
          <div className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
            <HugeiconsIcon aria-hidden className="size-5" icon={ComputerIcon} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{deviceTitle(device)}</span>
              {device.isCurrent && <Badge variant="secondary">当前设备</Badge>}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">IP {device.ipAddress || "未知"}</p>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>
                登录于 <time dateTime={device.createdAt}>{formatDateTime(device.createdAt)}</time>
              </span>
              <span>
                到期于 <time dateTime={device.expiresAt}>{formatDateTime(device.expiresAt)}</time>
              </span>
            </div>
          </div>
          {!device.isCurrent && (
            <Button
              aria-label={`退出设备 ${deviceTitle(device)}`}
              disabled={disabled}
              onClick={() => requestExit(device)}
              size="sm"
              type="button"
              variant="outline"
            >
              退出设备
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function LoginDevicesPanel({ readOnly }: { readOnly: boolean }) {
  const devices = useQuery($api.queryOptions("get", "/api/me/sessions"));
  const confirmation = useConfirmAction<LoginDevice | "all">();
  const items = devices.data?.items;
  const disabled = readOnly || confirmation.pending;

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3 border-b">
        <CardTitle>活跃会话</CardTitle>
        <Button
          disabled={disabled || !items?.some((item) => !item.isCurrent)}
          onClick={() => confirmation.request("all")}
          size="sm"
          type="button"
          variant="outline"
        >
          退出其他全部设备
        </Button>
      </CardHeader>
      <CardContent>
        {devices.isError ? (
          <QueryErrorAlert message="加载登录设备失败" onRetry={() => void devices.refetch()} />
        ) : devices.isPending ? (
          <output className="block text-muted-foreground">正在查看登录设备…</output>
        ) : items?.length ? (
          <LoginDeviceList disabled={disabled} items={items} requestExit={confirmation.request} />
        ) : (
          <p className="text-muted-foreground">暂无活跃的登录设备。</p>
        )}
      </CardContent>
      <ConfirmActionDialog
        confirmText="确认退出"
        controller={confirmation}
        description={(target) =>
          target === "all"
            ? "其他设备将立即退出，当前设备保持登录。"
            : `「${deviceTitle(target)}」将立即退出，再次使用时需要重新登录。`
        }
        onConfirm={(target, run) =>
          run(
            (api) =>
              target === "all"
                ? api.POST("/api/me/sessions/revoke-others")
                : api.DELETE("/api/me/sessions/{sessionId}", {
                    params: { path: { sessionId: target.id } },
                  }),
            {
              fallbackError: "退出设备失败",
              successMessage: target === "all" ? "其他设备已退出" : "设备已退出",
              invalidateKeys: INVALIDATE_SCOPES.meSessions,
            },
          )
        }
        title={(target) => (target === "all" ? "退出其他全部设备？" : "退出此设备？")}
      />
    </Card>
  );
}
