import { useQuery } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card";

import { $api } from "../../lib/api";
import { useConfirmAction } from "../../lib/confirm-action";
import { useAdminDateTime } from "../../lib/date";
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
  const formatDateTime = useAdminDateTime();
  // Keep the server's order for other Sessions when pinning the current one.
  const orderedItems = items.toSorted(
    (left, right) => Number(right.isCurrent) - Number(left.isCurrent),
  );

  return (
    <ul className="divide-y" aria-label="活跃设备">
      {orderedItems.map((device) => {
        const title = deviceTitle(device);
        const ipAddress = device.ipAddress || "未知";
        const loginTime = formatDateTime(device.createdAt);

        return (
          <li
            className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 px-4 py-3 data-current:bg-muted/50 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,2.5fr)_5rem] @3xl:items-center"
            data-current={device.isCurrent || undefined}
            key={device.id}
          >
            <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 self-center">
              <span className="font-medium wrap-anywhere">{title}</span>
              {device.isCurrent && <Badge variant="outline">当前设备</Badge>}
            </div>
            <dl className="col-span-full row-start-2 grid min-w-0 grid-cols-2 gap-x-4 gap-y-1.5 text-xs tabular-nums @3xl:col-span-1 @3xl:col-start-2 @3xl:row-start-1 @3xl:grid-cols-[minmax(0,1fr)_repeat(2,minmax(9rem,1fr))]">
              <div className="col-span-full flex min-w-0 flex-wrap items-baseline gap-x-2 @3xl:col-span-1 @3xl:block">
                <dt className="text-muted-foreground">IP 地址</dt>
                <dd className="break-all">{ipAddress}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">登录时间</dt>
                <dd>
                  <time dateTime={device.createdAt}>{loginTime}</time>
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">到期时间</dt>
                <dd>
                  <time dateTime={device.expiresAt}>{formatDateTime(device.expiresAt)}</time>
                </dd>
              </div>
            </dl>
            {!device.isCurrent && (
              <Button
                aria-label={`退出设备 ${title}，IP ${ipAddress}，登录于 ${loginTime}`}
                className="col-start-2 row-start-1 justify-self-end @3xl:col-start-3"
                disabled={disabled}
                onClick={() => requestExit(device)}
                size="sm"
                type="button"
                variant="ghost"
              >
                退出设备
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function LoginDevicesPanel({ readOnly }: { readOnly: boolean }) {
  const formatDateTime = useAdminDateTime();
  const devices = useQuery($api.queryOptions("get", "/api/me/sessions"));
  const confirmation = useConfirmAction<LoginDevice | "all">();
  const items = devices.isSuccess ? devices.data.items : undefined;
  const otherSessionCount = items?.filter((device) => !device.isCurrent).length ?? 0;
  const disabled = readOnly || confirmation.pending;

  return (
    <Card className="@container gap-0 py-0" size="sm">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b py-3">
        <div className="space-y-0.5">
          <CardTitle>活跃会话</CardTitle>
          {items?.length ? (
            <CardDescription className="text-xs">
              {otherSessionCount > 0 ? `${otherSessionCount} 个其他会话` : "没有其他会话"}
            </CardDescription>
          ) : null}
        </div>
        <Button
          disabled={disabled || otherSessionCount === 0}
          onClick={() => confirmation.request("all")}
          size="sm"
          type="button"
          variant="outline"
        >
          退出其他全部设备
        </Button>
      </CardHeader>
      <CardContent className="px-0">
        {items?.length ? (
          <LoginDeviceList disabled={disabled} items={items} requestExit={confirmation.request} />
        ) : (
          <div className="px-4 py-3">
            {devices.isError ? (
              <QueryErrorAlert message="加载登录设备失败" onRetry={() => void devices.refetch()} />
            ) : devices.isPending ? (
              <output className="block text-muted-foreground">正在加载登录设备…</output>
            ) : (
              <p className="text-muted-foreground">暂无活跃会话。</p>
            )}
          </div>
        )}
      </CardContent>
      <ConfirmActionDialog
        confirmText="确认退出"
        controller={confirmation}
        description={(target) =>
          target === "all"
            ? "其他设备将立即退出，当前设备保持登录。"
            : `「${deviceTitle(target)}」于 ${formatDateTime(target.createdAt)} 登录，IP ${target.ipAddress || "未知"}。退出后需要重新登录。`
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
