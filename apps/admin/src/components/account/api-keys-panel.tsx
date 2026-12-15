import { useQuery } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import type { PermissionCode } from "@workspace/shared";
import { DEFAULT_TIMEZONE } from "@workspace/shared/i18n";
import { DateTimePicker } from "@workspace/ui/blocks/datetime-picker";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { toast } from "@workspace/ui/components/toast";
import { useState } from "react";
import { useTimeZone, useTranslations } from "use-intl";
import { z } from "zod";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { useConfirmAction } from "../../lib/confirm-action";
import { parseDateTimeInput, useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { formValidation, useAdminForm } from "../admin-form";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";

type ApiKey = ApiComponents["schemas"]["ApiKey"];

export function ApiKeysPanel({ userId }: { userId?: string }) {
  const t = useTranslations("credentials");
  const formatDate = useAdminDateTime();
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

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>{t("keys")}</CardTitle>
        <Button
          type="button"
          disabled={!data?.grantablePermissions.length}
          onClick={() => setCreating(true)}
        >
          {t("createKey")}
        </Button>
      </CardHeader>
      <CardContent>
        {query.isError ? (
          <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />
        ) : null}
        {query.isPending ? <p className="text-sm text-muted-foreground">{t("loading")}</p> : null}
        {data?.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noKeys")}</p>
        ) : null}
        <ul className="divide-y">
          {data?.items.map((key) => (
            <li className="flex flex-wrap items-start justify-between gap-3 py-3" key={key.id}>
              <div className="min-w-0 space-y-1">
                <p className="font-medium">
                  {key.name} <code className="text-xs text-muted-foreground">{key.prefix}…</code>
                </p>
                <p className="text-sm">{t("expiresOn", { date: formatDate(key.expiresAt) })}</p>
                <p className="text-sm text-muted-foreground">
                  {key.lastUsedAt
                    ? t("usedOn", { date: formatDate(key.lastUsedAt) })
                    : t("neverUsed")}
                  {key.lastUsedIp ? <span className="ms-2 font-mono">{key.lastUsedIp}</span> : null}
                </p>
                <p className="text-xs break-all text-muted-foreground">
                  {key.permissions.join(", ")}
                </p>
              </div>
              {key.revokedAt ? (
                <span className="text-sm text-muted-foreground">{t("revoked")}</span>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => revocation.request(key)}
                >
                  {t("revoke")}
                </Button>
              )}
            </li>
          ))}
        </ul>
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
        description={(key) => t("confirmRevoke", { name: key.name })}
        confirmText={t("revoke")}
        onConfirm={(key, run) =>
          run(
            (api) =>
              userId
                ? api.DELETE("/api/users/{id}/api-keys/{keyId}", {
                    params: { path: { id: userId, keyId: key.id } },
                  })
                : api.DELETE("/api/me/api-keys/{keyId}", { params: { path: { keyId: key.id } } }),
            { fallbackError: t("changeFailed"), invalidateKeys: INVALIDATE_SCOPES.apiKeys },
          )
        }
      />
      <Dialog open={revealed !== null} onOpenChange={(open) => !open && setRevealed(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("keyCreated")}</DialogTitle>
            <DialogDescription>{t("copyNow")}</DialogDescription>
          </DialogHeader>
          {revealed ? (
            <>
              <code className="rounded bg-muted p-3 break-all select-all">{revealed}</code>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(revealed)
                    .then(() => toast.success(t("copied")));
                }}
              >
                {t("copyKey")}
              </Button>
            </>
          ) : null}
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
  const permissionLabels = useTranslations("permissions");
  const action = useApiAction();
  const form = useAdminForm({
    defaultValues: { name: "", expiresAt: "", permissions: [] as string[] },
    ...formValidation(
      z.object({
        name: z.string().trim().min(1).max(80),
        expiresAt: z.string().refine((value) => parseDateTimeInput(value, timezone) !== null),
        permissions: z.array(z.string()).min(1),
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
  return (
    <form.AppForm>
      <form.Dialog
        open
        title={t("createKey")}
        onOpenChange={(open) => !open && onClose()}
        submitLabel={t("createKey")}
        submitPendingLabel={t("loading")}
      >
        <form.AppField name="name">
          {(field) => <field.Text label={t("keyName")} required />}
        </form.AppField>
        <form.AppField name="expiresAt">
          {(field) => (
            <field.Control label={t("expiration", { timezone })} required>
              {(attributes) => (
                <DateTimePicker
                  {...attributes}
                  required
                  showSeconds
                  value={field.state.value}
                  onValueChange={field.handleChange}
                />
              )}
            </field.Control>
          )}
        </form.AppField>
        <form.AppField name="permissions">
          {(field) => (
            <field.CheckboxGroup
              id="api-key-permissions"
              label={t("permissions")}
              required
              items={permissions.map((value) => ({
                value,
                label: permissionLabels.has(value as PermissionCode)
                  ? permissionLabels(value as PermissionCode)
                  : value,
              }))}
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}
