import { AlertCircleIcon, CheckmarkCircle01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import { Button } from "@tenson/ui/components/button";
import { cn } from "@tenson/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { useAdminForm } from "../../form/admin-form";
import { SettingsPanelSkeleton } from "../../system/settings-panel-skeleton";

const path = "/api/agents/settings/sandbox";
type Settings = ApiComponents["schemas"]["SandboxSettings"];
const limits = [
  ["timeoutMs", 100, 120000, 100],
  ["cpuLimit", 0.1, 8, 0.1],
  ["memoryMb", 32, 4096, 1],
  ["diskMb", 1, 1024, 1],
  ["maxOutputBytes", 1, 262144, 1],
] as const;

export function SandboxSettingsForm({ canUpdate }: { canUpdate: boolean }) {
  const query = $api.useQuery("get", path);
  const t = useTranslations("agent.settings");
  if (query.isError)
    return <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />;
  if (!query.data) return <SettingsPanelSkeleton label={t("loading")} rows={4} />;
  return <SettingsEditor settings={query.data} canUpdate={canUpdate} />;
}

function fields({ hasCredential: _hasCredential, ...settings }: Settings) {
  return { ...settings, credential: "", clear: false };
}
function SettingsEditor({ settings, canUpdate }: { settings: Settings; canUpdate: boolean }) {
  const t = useTranslations("agent.sandbox");
  const common = useTranslations("system.common");
  const settingsLabels = useTranslations("system.settings");
  const action = useApiAction();
  const [result, setResult] = useState<{ ok: boolean; latencyMs: number }>();
  const form = useAdminForm({
    defaultValues: fields(settings),
    onSubmit: async ({ value, formApi }) => {
      const { clear, credential, ...values } = value;
      setResult(undefined);
      await action.run(
        (api) =>
          api.PUT(path, {
            body: { ...values, credential: clear ? null : credential.trim() || undefined },
          }),
        {
          fallbackError: t("saveFailed"),
          successMessage: t("saved"),
          invalidateKeys: INVALIDATE_SCOPES.agentSandbox,
          onSuccess: (data) => {
            if (data) formApi.reset(fields(data));
          },
        },
      );
    },
  });
  const values = useSelector(form.store, (s) => s.values);
  const dirty = useSelector(form.store, (s) => s.isDirty);
  const active = values.mode !== "disabled";
  const mustReplace =
    settings.hasCredential &&
    settings.endpoint !== values.endpoint &&
    !values.clear &&
    !values.credential;
  const blocked =
    !canUpdate ||
    action.pending ||
    mustReplace ||
    (active && !values.endpoint.trim()) ||
    limits.some(([key]) => values[key] === null);
  return (
    <form.AppForm>
      <form.Form className="max-w-3xl" blocked={blocked} protectUnsaved={canUpdate}>
        <div className="overflow-hidden rounded-xl border bg-card shadow-2xs">
          <div className="space-y-1 border-b px-5 py-4 sm:px-6">
            <h2 className="text-base font-semibold tracking-tight text-foreground">{t("title")}</h2>
            <p className="text-sm text-muted-foreground">{t("description")}</p>
          </div>
          <fieldset disabled={!canUpdate || action.pending} className="divide-y divide-border/70">
            <div className="px-5 py-5 sm:px-6">
              <form.AppField name="mode">
                {(field) => (
                  <field.Segmented
                    fullWidth
                    label={t("mode")}
                    items={(["disabled", "remote", "container_gateway"] as const).map((value) => ({
                      value,
                      label: t(value),
                    }))}
                  />
                )}
              </form.AppField>
            </div>
            <div
              className={cn(
                "space-y-4 px-5 py-5 transition-opacity sm:px-6",
                !active && "opacity-60",
              )}
            >
              <h3 className="text-sm font-medium text-foreground">{t("connectionTitle")}</h3>
              <form.AppField name="endpoint">
                {(field) => (
                  <field.Text
                    label={t("endpoint")}
                    type="url"
                    placeholder="https://sandbox.example.com"
                    required={active}
                    maxLength={2048}
                  />
                )}
              </form.AppField>
              {canUpdate && (
                <>
                  <form.AppField name="credential">
                    {(field) => (
                      <field.Password
                        label={t("credential")}
                        disabled={values.clear}
                        required={mustReplace}
                        description={
                          mustReplace ? t("change") : settings.hasCredential ? t("keep") : undefined
                        }
                        maxLength={4096}
                      />
                    )}
                  </form.AppField>
                  {settings.hasCredential && (
                    <div className="rounded-lg border bg-muted/25 px-3.5 py-2.5">
                      <form.AppField name="clear">
                        {(field) => <field.Switch label={t("clear")} />}
                      </form.AppField>
                    </div>
                  )}
                </>
              )}
            </div>
            <div
              className={cn(
                "space-y-4 px-5 py-5 transition-opacity sm:px-6",
                !active && "opacity-60",
              )}
            >
              <div className="space-y-1">
                <h3 className="text-sm font-medium text-foreground">{t("limitsTitle")}</h3>
                <p className="text-xs text-muted-foreground">{t("limitsDescription")}</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {limits.map(([name, min, max, step]) => (
                  <form.AppField key={name} name={name}>
                    {(field) => (
                      <field.Number label={t(name)} min={min} max={max} step={step} required />
                    )}
                  </form.AppField>
                ))}
              </div>
            </div>
          </fieldset>
          {canUpdate && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/25 px-5 py-3.5 sm:px-6">
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={dirty || !active || action.pending}
                  onClick={() => {
                    setResult(undefined);
                    void action.run((api) => api.POST("/api/agents/settings/sandbox/test"), {
                      fallbackError: t("failed"),
                      onSuccess: (data) => setResult(data),
                    });
                  }}
                >
                  {t("test")}
                </Button>
                <output
                  className={cn(
                    "inline-flex items-center gap-1.5 text-xs",
                    dirty
                      ? "text-muted-foreground"
                      : result?.ok
                        ? "font-medium text-emerald-600 dark:text-emerald-400"
                        : result
                          ? "font-medium text-destructive"
                          : "text-muted-foreground",
                  )}
                >
                  {dirty ? (
                    t("saveFirst")
                  ) : result ? (
                    result.ok ? (
                      <>
                        <HugeiconsIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0"
                          icon={CheckmarkCircle01Icon}
                        />
                        <span>{t("connected", { ms: result.latencyMs })}</span>
                      </>
                    ) : (
                      <>
                        <HugeiconsIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0"
                          icon={AlertCircleIcon}
                        />
                        <span>{t("failed")}</span>
                      </>
                    )
                  ) : null}
                </output>
              </div>
              <div className="flex items-center gap-3">
                {dirty ? (
                  <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
                    {settingsLabels("unsavedChanges")}
                  </span>
                ) : null}
                <Button type="submit" disabled={blocked}>
                  {common("save")}
                </Button>
              </div>
            </div>
          )}
        </div>
      </form.Form>
    </form.AppForm>
  );
}
