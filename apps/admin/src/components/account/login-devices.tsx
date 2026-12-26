import { LaptopIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tenson/ui/components/card";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { useConfirmAction } from "../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../lib/i18n/date";
import { ConfirmActionDialog } from "../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../feedback/query-error-alert";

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
            className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 px-5 py-3.5 data-current:bg-muted/40 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,2.5fr)_5.5rem] @3xl:items-center"
            data-current={device.isCurrent || undefined}
            key={device.id}
          >
            <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 self-center">
              <span className="font-medium wrap-anywhere">{title}</span>
              {device.isCurrent && <DictBadge variant="success">{t("currentDevice")}</DictBadge>}
            </div>
            <dl className="col-span-full row-start-2 grid min-w-0 grid-cols-2 gap-x-4 gap-y-1.5 text-xs tabular-nums @3xl:col-span-1 @3xl:col-start-2 @3xl:row-start-1 @3xl:grid-cols-[minmax(0,1fr)_repeat(2,minmax(9rem,1fr))]">
              <div className="col-span-full flex min-w-0 flex-wrap items-baseline gap-x-2 @3xl:col-span-1 @3xl:block">
                <dt className="text-muted-foreground">{t("ipAddress")}</dt>
                <dd className="font-mono break-all">{ipAddress}</dd>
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
                className="col-start-2 row-start-1 justify-self-end text-destructive hover:bg-destructive/10 hover:text-destructive @3xl:col-start-3"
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
    <Card className="@container gap-0 py-0">
      <CardHeader className="flex flex-wrap items-center justify-between gap-3 border-b py-4">
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
            <HugeiconsIcon aria-hidden="true" className="size-4" icon={LaptopIcon} />
          </div>
          <div className="space-y-0.5">
            <CardTitle>{t("activeSessions")}</CardTitle>
            <CardDescription className="text-xs">
              {items?.length
                ? otherSessionCount > 0
                  ? t("otherSessionCount", { count: otherSessionCount })
                  : t("noOtherSessions")
                : t("devicesDescription")}
            </CardDescription>
          </div>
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
          <div className="px-5 py-4">
            {devices.isError ? (
              <QueryErrorAlert
                message={t("loadDevicesFailed")}
                onRetry={() => void devices.refetch()}
              />
            ) : devices.isPending ? (
              <div className="space-y-3" aria-busy="true" aria-label={t("loadingDevices")}>
                <Skeleton className="h-12 w-full rounded-lg" />
                <Skeleton className="h-12 w-full rounded-lg" />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t("noActiveSessions")}</p>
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
        variant="destructive"
      />
    </Card>
  );
}
