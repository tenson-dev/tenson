import { TZDate } from "@date-fns/tz";
import { Add01Icon, Copy01Icon, Key02Icon, Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQuery } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import {
  validationMessage,
  PERMISSIONS,
  type AuditActionModuleValue,
  type PermissionCode,
} from "@tenson/shared";
import { DEFAULT_TIMEZONE } from "@tenson/shared/i18n";
import { DateTimePicker } from "@tenson/ui/blocks/datetime-picker";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tenson/ui/components/card";
import { Checkbox } from "@tenson/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tenson/ui/components/dialog";
import { Input } from "@tenson/ui/components/input";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { toast } from "@tenson/ui/components/toast";
import { addDays, format } from "date-fns";
import { useMemo, useState } from "react";
import { useTimeZone, useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api/api-action";
import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { useConfirmAction } from "../../lib/hooks/confirm-action";
import { DATE_TIME_INPUT_PATTERN, parseDateTimeInput, useAdminDateTime } from "../../lib/i18n/date";
import { ConfirmActionDialog } from "../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { formValidation, useAdminForm } from "../form/admin-form";

type ApiKey = ApiComponents["schemas"]["ApiKey"];

type ExpiryPreset = "7d" | "30d" | "90d" | "1y" | "custom";

const PRESET_DAYS: Record<Exclude<ExpiryPreset, "custom">, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
  "1y": 365,
};

const VISIBLE_PERMISSION_LIMIT = 4;

function formatPresetInputValue(days: number, timezone: string): string {
  const target = addDays(new TZDate(Date.now(), timezone), days);
  return format(target, DATE_TIME_INPUT_PATTERN);
}

function ApiKeyRow({
  apiKey,
  nowMs,
  onRevoke,
}: {
  apiKey: ApiKey;
  nowMs: number | null;
  onRevoke: (key: ApiKey) => void;
}) {
  const t = useTranslations("credentials");
  const permissionLabels = useTranslations("permissions");
  const formatDate = useAdminDateTime();
  const [expanded, setExpanded] = useState(false);

  const isExpired = !apiKey.revokedAt && nowMs !== null && Date.parse(apiKey.expiresAt) <= nowMs;
  const hiddenCount = Math.max(0, apiKey.permissions.length - VISIBLE_PERMISSION_LIMIT);
  const visiblePermissions = expanded
    ? apiKey.permissions
    : apiKey.permissions.slice(0, VISIBLE_PERMISSION_LIMIT);

  return (
    <li className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium wrap-anywhere">{apiKey.name}</span>
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
            {apiKey.prefix}…
          </code>
          {apiKey.revokedAt ? (
            <DictBadge variant="secondary">{t("revoked")}</DictBadge>
          ) : isExpired ? (
            <DictBadge variant="warning">{t("expired")}</DictBadge>
          ) : (
            <DictBadge variant="success">{t("active")}</DictBadge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <span>{t("expiresOn", { date: formatDate(apiKey.expiresAt) })}</span>
          <span aria-hidden="true">·</span>
          <span>
            {apiKey.lastUsedAt
              ? t("usedOn", { date: formatDate(apiKey.lastUsedAt) })
              : t("neverUsed")}
          </span>
          {apiKey.lastUsedIp ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-foreground/80">{apiKey.lastUsedIp}</span>
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {visiblePermissions.map((code) => (
            <Badge className="font-normal" key={code} variant="secondary">
              {permissionLabels.has(code as PermissionCode)
                ? permissionLabels(code as PermissionCode)
                : code}
            </Badge>
          ))}
          {hiddenCount > 0 ? (
            <Button
              className="h-5 px-1.5 text-xs text-muted-foreground"
              onClick={() => setExpanded((prev) => !prev)}
              size="xs"
              type="button"
              variant="ghost"
            >
              {expanded ? t("showLess") : t("morePermissions", { count: hiddenCount })}
            </Button>
          ) : null}
        </div>
      </div>

      {!apiKey.revokedAt ? (
        <Button
          className="shrink-0 self-start text-destructive hover:bg-destructive/10 hover:text-destructive"
          type="button"
          size="sm"
          variant="outline"
          onClick={() => onRevoke(apiKey)}
        >
          {t("revoke")}
        </Button>
      ) : null}
    </li>
  );
}

export function ApiKeysPanel({ userId }: { userId?: string }) {
  const t = useTranslations("credentials");
  const personal = useQuery({ ...$api.queryOptions("get", "/api/me/api-keys"), enabled: !userId });
  const service = useQuery({
    ...$api.queryOptions("get", "/api/users/{id}/api-keys", {
      params: { path: { id: userId ?? "" } },
    }),
    enabled: Boolean(userId),
  });
  const query = userId ? service : personal;
  const revocation = useConfirmAction<ApiKey>();
  const [creating, setCreating] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  const data = query.data;
  const nowMs = query.dataUpdatedAt || null;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
            <HugeiconsIcon aria-hidden="true" className="size-4" icon={Key02Icon} />
          </div>
          <div className="min-w-0 space-y-1">
            <CardTitle>{t("keys")}</CardTitle>
            <CardDescription>{t("keysDescription")}</CardDescription>
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          disabled={!data?.grantablePermissions.length}
          onClick={() => setCreating(true)}
        >
          <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Add01Icon} />
          {t("createKey")}
        </Button>
      </CardHeader>
      <CardContent>
        {query.isError ? (
          <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />
        ) : query.isPending ? (
          <div className="space-y-2.5" aria-busy="true" aria-label={t("loading")}>
            <Skeleton className="h-16 w-full rounded-lg" />
            <Skeleton className="h-16 w-full rounded-lg" />
          </div>
        ) : data?.items.length === 0 ? (
          <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            {t("noKeys")}
          </div>
        ) : (
          <ul className="divide-y rounded-lg border">
            {data?.items.map((key) => (
              <ApiKeyRow apiKey={key} key={key.id} nowMs={nowMs} onRevoke={revocation.request} />
            ))}
          </ul>
        )}
      </CardContent>
      {creating && data ? (
        <CreateApiKeyDialog
          userId={userId}
          permissions={data.grantablePermissions}
          onClose={() => setCreating(false)}
          onReveal={setRevealed}
        />
      ) : null}
      <ConfirmActionDialog
        controller={revocation}
        title={t("revoke")}
        description={(key) =>
          key.permissions.includes(PERMISSIONS.AGENT_CHAT)
            ? t("confirmRevokeWithMemories", { name: key.name })
            : t("confirmRevoke", { name: key.name })
        }
        confirmText={t("revokeConfirm")}
        variant="destructive"
        onConfirm={(key, run) =>
          run(
            (api) =>
              userId
                ? api.DELETE("/api/users/{id}/api-keys/{keyId}", {
                    params: { path: { id: userId, keyId: key.id } },
                  })
                : api.DELETE("/api/me/api-keys/{keyId}", { params: { path: { keyId: key.id } } }),
            {
              fallbackError: t("changeFailed"),
              successMessage: t("keyRevoked"),
              invalidateKeys: INVALIDATE_SCOPES.apiKeys,
            },
          )
        }
      />
      <Dialog open={revealed !== null} onOpenChange={(open) => !open && setRevealed(null)}>
        <DialogContent className="flex max-h-dvh flex-col" data-agent-hidden>
          <DialogHeader>
            <DialogTitle>{t("keyCreated")}</DialogTitle>
            <DialogDescription>{t("copyNow")}</DialogDescription>
          </DialogHeader>
          <ScrollArea className="min-h-0">
            {revealed ? (
              <code className="block rounded-lg border bg-muted/40 p-3 font-mono text-xs break-all select-all">
                {revealed}
              </code>
            ) : null}
          </ScrollArea>
          <DialogFooter>
            {revealed ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(revealed)
                    .then(() => toast.success(t("copied")));
                }}
              >
                <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Copy01Icon} />
                {t("copyKey")}
              </Button>
            ) : null}
            <Button type="button" onClick={() => setRevealed(null)}>
              {t("savedKeyConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function CreateApiKeyDialog({
  userId,
  permissions,
  onClose,
  onReveal,
}: {
  userId?: string;
  permissions: string[];
  onClose: () => void;
  onReveal: (token: string) => void;
}) {
  const t = useTranslations("credentials");
  const timezone = useTimeZone() ?? DEFAULT_TIMEZONE;
  const formatDate = useAdminDateTime();
  const permissionLabels = useTranslations("permissions");
  const auditModuleLabels = useTranslations("auditModules");
  const action = useApiAction();
  const [preset, setPreset] = useState<ExpiryPreset>("30d");
  const [search, setSearch] = useState("");

  const [defaultValues] = useState(() => ({
    name: "",
    expiresAt: formatPresetInputValue(PRESET_DAYS["30d"], timezone),
    permissions: [] as string[],
  }));
  const form = useAdminForm({
    defaultValues,
    ...formValidation(
      z.object({
        name: z
          .string()
          .trim()
          .min(1, validationMessage("validation.apiKeyNameRequired"))
          .max(80, validationMessage("validation.apiKeyNameMax")),
        expiresAt: z
          .string()
          .refine(
            (value) => parseDateTimeInput(value, timezone) !== null,
            validationMessage("validation.apiKeyExpirationInvalid"),
          ),
        permissions: z
          .array(z.string())
          .min(1, validationMessage("validation.apiKeyPermissionsRequired")),
      }),
    ),
    onSubmit: async ({ value }) => {
      const body = { ...value, expiresAt: parseDateTimeInput(value.expiresAt, timezone)! };
      await action.run(
        (api) =>
          userId
            ? api.POST("/api/users/{id}/api-keys", { params: { path: { id: userId } }, body })
            : api.POST("/api/me/api-keys", { body }),
        {
          fallbackError: t("changeFailed"),
          invalidateKeys: INVALIDATE_SCOPES.apiKeys,
          onSuccess: (result) => {
            if (result) {
              onClose();
              onReveal(result.token);
            }
          },
        },
      );
    },
  });

  const permissionItems = useMemo(
    () =>
      permissions.map((value) => {
        const label = permissionLabels.has(value as PermissionCode)
          ? permissionLabels(value as PermissionCode)
          : value;
        const segments = value.split(":", 2);
        const rawGroupKey = segments.join(":");
        const modulePrefix = `${rawGroupKey}:` as AuditActionModuleValue;
        const topSegment = segments[0] as PermissionCode;
        // 分组键与标题使用同一层级，避免同一顶级权限下出现多个同名分组。
        const group = auditModuleLabels.has(modulePrefix)
          ? { groupKey: rawGroupKey, groupLabel: auditModuleLabels(modulePrefix) }
          : permissionLabels.has(topSegment)
            ? { groupKey: topSegment, groupLabel: permissionLabels(topSegment) }
            : { groupKey: "__other__", groupLabel: t("otherPermissionsGroup") };
        return { value, label, ...group };
      }),
    [permissions, permissionLabels, auditModuleLabels, t],
  );

  const filteredGroups = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    const matched = keyword
      ? permissionItems.filter(
          (item) =>
            item.label.toLowerCase().includes(keyword) ||
            item.value.toLowerCase().includes(keyword) ||
            item.groupLabel.toLowerCase().includes(keyword),
        )
      : permissionItems;
    return Array.from(Map.groupBy(matched, (item) => item.groupKey).entries()).map(
      ([groupKey, items]) => ({
        groupKey,
        groupLabel: items[0]!.groupLabel,
        items,
      }),
    );
  }, [permissionItems, search]);

  return (
    <form.AppForm>
      <form.Dialog
        open
        contentClassName="sm:max-w-lg"
        title={t("createKey")}
        onOpenChange={(open) => !open && onClose()}
        submitLabel={t("createKey")}
        submitPendingLabel={t("loading")}
      >
        <form.AppField name="name">
          {(field) => <field.Text label={t("keyName")} required />}
        </form.AppField>

        <form.AppField name="expiresAt">
          {(field) => {
            const parsedIso = field.state.value
              ? parseDateTimeInput(field.state.value, timezone)
              : null;
            return (
              <field.Control label={t("expiration", { timezone })} required>
                {(attributes) => (
                  <div className="space-y-2.5">
                    <SegmentedControl<ExpiryPreset>
                      fullWidth
                      size="sm"
                      value={preset}
                      onValueChange={(next) => {
                        if (!next) return;
                        setPreset(next);
                        if (next !== "custom") {
                          field.handleChange(formatPresetInputValue(PRESET_DAYS[next], timezone));
                        }
                      }}
                    >
                      <SegmentedControlIndicator />
                      <SegmentedControlItem value="7d">{t("expiryPreset7d")}</SegmentedControlItem>
                      <SegmentedControlItem value="30d">
                        {t("expiryPreset30d")}
                      </SegmentedControlItem>
                      <SegmentedControlItem value="90d">
                        {t("expiryPreset90d")}
                      </SegmentedControlItem>
                      <SegmentedControlItem value="1y">{t("expiryPreset1y")}</SegmentedControlItem>
                      <SegmentedControlItem value="custom">
                        {t("expiryPresetCustom")}
                      </SegmentedControlItem>
                    </SegmentedControl>
                    {preset === "custom" ? (
                      <DateTimePicker
                        {...attributes}
                        required
                        showSeconds
                        value={field.state.value}
                        onValueChange={field.handleChange}
                      />
                    ) : parsedIso ? (
                      <p className="text-xs text-muted-foreground tabular-nums">
                        {t("expiresOn", { date: formatDate(parsedIso) })}
                      </p>
                    ) : null}
                  </div>
                )}
              </field.Control>
            );
          }}
        </form.AppField>

        <form.AppField name="permissions">
          {(field) => {
            const selectedSet = new Set(field.state.value);
            const toggleOne = (code: string, checked: boolean) => {
              const next = new Set(selectedSet);
              if (checked) next.add(code);
              else next.delete(code);
              field.handleChange([...next]);
            };
            const toggleGroup = (codes: string[]) => {
              const allChecked = codes.every((code) => selectedSet.has(code));
              const next = new Set(selectedSet);
              for (const code of codes) {
                if (allChecked) next.delete(code);
                else next.add(code);
              }
              field.handleChange([...next]);
            };

            return (
              <field.Control
                group
                id="api-key-permissions"
                label={t("permissions")}
                required
                labelAction={
                  <div className="flex items-center gap-2 text-xs">
                    <Badge variant="secondary">
                      {t("selectedCount", { count: field.state.value.length })}
                    </Badge>
                    <Button
                      className="h-auto p-0 text-xs"
                      onClick={() => field.handleChange(permissions)}
                      size="xs"
                      type="button"
                      variant="link"
                    >
                      {t("selectAll")}
                    </Button>
                    {field.state.value.length > 0 ? (
                      <Button
                        className="h-auto p-0 text-xs text-muted-foreground"
                        onClick={() => field.handleChange([])}
                        size="xs"
                        type="button"
                        variant="link"
                      >
                        {t("clearAll")}
                      </Button>
                    ) : null}
                  </div>
                }
              >
                {(attrs) => (
                  <fieldset
                    aria-describedby={attrs["aria-describedby"]}
                    aria-labelledby={attrs["aria-labelledby"]}
                    className="space-y-2.5 text-foreground"
                    id={attrs.id}
                  >
                    <div className="relative">
                      <HugeiconsIcon
                        aria-hidden="true"
                        className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                        icon={Search01Icon}
                      />
                      <Input
                        aria-label={t("searchPermissions")}
                        className="h-8 ps-8 text-xs"
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={t("searchPermissions")}
                        type="search"
                        value={search}
                      />
                    </div>
                    <ScrollArea className="h-56 rounded-lg border">
                      {filteredGroups.length === 0 ? (
                        <p className="p-4 text-center text-xs text-muted-foreground">
                          {t("noMatchingPermissions")}
                        </p>
                      ) : (
                        <div className="divide-y">
                          {filteredGroups.map((group) => {
                            const groupCodes = group.items.map((item) => item.value);
                            const allGroupSelected = groupCodes.every((code) =>
                              selectedSet.has(code),
                            );
                            return (
                              <fieldset
                                aria-label={group.groupLabel}
                                className="min-w-0 space-y-2 p-3"
                                key={group.groupKey}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-medium text-muted-foreground">
                                    {group.groupLabel}
                                  </span>
                                  <Button
                                    className="h-auto p-0 text-xs"
                                    onClick={() => toggleGroup(groupCodes)}
                                    size="xs"
                                    type="button"
                                    variant="link"
                                  >
                                    {allGroupSelected ? t("clearAll") : t("selectAll")}
                                  </Button>
                                </div>
                                <div className="grid gap-1.5 sm:grid-cols-2">
                                  {group.items.map((item) => {
                                    const checkboxId = `api-key-perm-${item.value}`;
                                    return (
                                      <div
                                        className="flex items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-muted/50"
                                        key={item.value}
                                      >
                                        <Checkbox
                                          checked={selectedSet.has(item.value)}
                                          id={checkboxId}
                                          onCheckedChange={(checked) =>
                                            toggleOne(item.value, Boolean(checked))
                                          }
                                        />
                                        <label
                                          className="min-w-0 flex-1 cursor-pointer truncate"
                                          htmlFor={checkboxId}
                                          title={item.value}
                                        >
                                          {item.label}
                                        </label>
                                      </div>
                                    );
                                  })}
                                </div>
                              </fieldset>
                            );
                          })}
                        </div>
                      )}
                    </ScrollArea>
                  </fieldset>
                )}
              </field.Control>
            );
          }}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}
