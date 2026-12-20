import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import { Button } from "@tenson/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { useAdminForm } from "../admin-form";
import { QueryErrorAlert } from "../query-error-alert";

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
  if (!query.data)
    return <output className="block text-sm text-muted-foreground">{t("loading")}</output>;
  return <SettingsEditor settings={query.data} canUpdate={canUpdate} />;
}

function fields({ hasCredential: _hasCredential, ...settings }: Settings) {
  return { ...settings, credential: "", clear: false };
}
function SettingsEditor({ settings, canUpdate }: { settings: Settings; canUpdate: boolean }) {
  const t = useTranslations("agent.sandbox");
  const common = useTranslations("system.common");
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
      <form.Form className="max-w-3xl space-y-5" blocked={blocked} protectUnsaved={canUpdate}>
        <p className="text-sm text-muted-foreground">{t("description")}</p>
        <fieldset
          disabled={!canUpdate || action.pending}
          className="space-y-4 rounded-xl border bg-muted/20 p-4"
        >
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
                <form.AppField name="clear">
                  {(field) => <field.Switch label={t("clear")} />}
                </form.AppField>
              )}
            </>
          )}
          <div className="grid gap-4 border-t pt-4 sm:grid-cols-2 lg:grid-cols-3">
            {limits.map(([name, min, max, step]) => (
              <form.AppField key={name} name={name}>
                {(field) => (
                  <field.Number label={t(name)} min={min} max={max} step={step} required />
                )}
              </form.AppField>
            ))}
          </div>
        </fieldset>
        {canUpdate && (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={blocked}>
              {common("save")}
            </Button>
            <Button
              type="button"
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
            <output className="text-xs text-muted-foreground">
              {dirty
                ? t("saveFirst")
                : result
                  ? result.ok
                    ? t("connected", { ms: result.latencyMs })
                    : t("failed")
                  : null}
            </output>
          </div>
        )}
      </form.Form>
    </form.AppForm>
  );
}
