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
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useConfirmAction } from "../../lib/confirm-action";
import { useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";

type LoginDevice = ApiComponents["schemas"]["OwnActiveSession"];

function deviceTitle(device: LoginDevice, unknown: string) {
  return [device.browser, device.operatingSystem].filter(Boolean).join(" · ") || unknown;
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
  const t = useTranslations("account");
  // Keep the server's order for other Sessions when pinning the current one.
  const orderedItems = items.toSorted(
    (left, right) => Number(right.isCurrent) - Number(left.isCurrent),
  );

  return (
    <ul className="divide-y" aria-label={t("activeDevices")}>
      {orderedItems.map((device) => {
        const title = deviceTitle(device, t("unknownDevice"));
        const ipAddress = device.ipAddress || t("unknown");
        const loginTime = formatDateTime(device.createdAt);

        return (
          <li
            className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 px-4 py-3 data-current:bg-muted/50 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,2.5fr)_5rem] @3xl:items-center"
            data-current={device.isCurrent || undefined}
            key={device.id}
          >
            <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 self-center">
              <span className="font-medium wrap-anywhere">{title}</span>
              {device.isCurrent && <Badge variant="outline">{t("currentDevice")}</Badge>}
            </div>
            <dl className="col-span-full row-start-2 grid min-w-0 grid-cols-2 gap-x-4 gap-y-1.5 text-xs tabular-nums @3xl:col-span-1 @3xl:col-start-2 @3xl:row-start-1 @3xl:grid-cols-[minmax(0,1fr)_repeat(2,minmax(9rem,1fr))]">
              <div className="col-span-full flex min-w-0 flex-wrap items-baseline gap-x-2 @3xl:col-span-1 @3xl:block">
                <dt className="text-muted-foreground">{t("ipAddress")}</dt>
                <dd className="break-all">{ipAddress}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("loginAt")}</dt>
                <dd>
                  <time dateTime={device.createdAt}>{loginTime}</time>
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("expiresAt")}</dt>
                <dd>
                  <time dateTime={device.expiresAt}>{formatDateTime(device.expiresAt)}</time>
                </dd>
              </div>
            </dl>
            {!device.isCurrent && (
              <Button
                aria-label={t("exitDeviceLabel", { device: title, ip: ipAddress, date: loginTime })}
                className="col-start-2 row-start-1 justify-self-end @3xl:col-start-3"
                disabled={disabled}
                onClick={() => requestExit(device)}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("exitDevice")}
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
  const t = useTranslations("account");
  const devices = useQuery($api.queryOptions("get", "/api/me/sessions"));
  const confirmation = useConfirmAction<LoginDevice | "all">();
  const items = devices.isSuccess ? devices.data.items : undefined;
  const otherSessionCount = items?.filter((device) => !device.isCurrent).length ?? 0;
  const disabled = readOnly || confirmation.pending;

  return (
    <Card className="@container gap-0 py-0" size="sm">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b py-3">
        <div className="space-y-0.5">
          <CardTitle>{t("activeSessions")}</CardTitle>
          {items?.length ? (
            <CardDescription className="text-xs">
              {otherSessionCount > 0
                ? t("otherSessionCount", { count: otherSessionCount })
                : t("noOtherSessions")}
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
          {t("exitOtherDevices")}
        </Button>
      </CardHeader>
      <CardContent className="px-0">
        {items?.length ? (
          <LoginDeviceList disabled={disabled} items={items} requestExit={confirmation.request} />
        ) : (
          <div className="px-4 py-3">
            {devices.isError ? (
              <QueryErrorAlert
                message={t("loadDevicesFailed")}
                onRetry={() => void devices.refetch()}
              />
            ) : devices.isPending ? (
              <output className="block text-muted-foreground">{t("loadingDevices")}</output>
            ) : (
              <p className="text-muted-foreground">{t("noActiveSessions")}</p>
            )}
          </div>
        )}
      </CardContent>
      <ConfirmActionDialog
        confirmText={t("confirmExit")}
        controller={confirmation}
        description={(target) =>
          target === "all"
            ? t("exitAllDescription")
            : t("exitOneDescription", {
                device: deviceTitle(target, t("unknownDevice")),
                date: formatDateTime(target.createdAt),
                ip: target.ipAddress || t("unknown"),
              })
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
              fallbackError: t("exitFailed"),
              successMessage: target === "all" ? t("otherDevicesExited") : t("deviceExited"),
              invalidateKeys: INVALIDATE_SCOPES.meSessions,
            },
          )
        }
        title={(target) => (target === "all" ? t("exitAllTitle") : t("exitOneTitle"))}
      />
    </Card>
  );
}
