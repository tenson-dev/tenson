import { DATA_SCOPES, validationMessage } from "@tenson/shared";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { ApiHttpError } from "../../lib/api/api-error";
import { apiFetchClient } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { useAuthz } from "../../lib/auth/authz";
import { INTEGER_NUMBER_FORMAT } from "../../lib/table/sort-order";
import { formValidation, useAdminForm, useDialogFormAction } from "../form/admin-form";
import { metrics, periods, type QuotaItem, scopes, useQuotaLabels } from "./options";

const validation = z
  .object({
    scopeType: z.enum(scopes),
    scopeId: z.string().trim().max(128).nullable(),
    metricCode: z.enum(metrics),
    period: z.enum(periods),
    limit: z
      .int()
      .positive()
      .nullable()
      .refine((value) => value !== null, validationMessage("validation.scaffoldFieldRequired")),
  })
  .refine((value) => value.scopeType === "global" || !!value.scopeId, {
    path: ["scopeId"],
    error: validationMessage("validation.scaffoldFieldRequired"),
  });

export function QuotaDialog({
  editing,
  onClose,
}: {
  editing: QuotaItem | null;
  onClose: () => void;
}) {
  const t = useTranslations("metering");
  const common = useTranslations("system.common");
  const { names, target, scopeOptions, metricOptions, periodOptions, periodLabel } =
    useQuotaLabels();
  const actor = useAuthz();
  const all =
    actor?.isSuperAdmin || actor?.dataScopes.some((rule) => rule.dataScope === DATA_SCOPES.ALL);
  const available = scopeOptions.filter(
    ({ value }) =>
      all ||
      value === "user" ||
      (value === "dept" && actor?.dataScopes.some((rule) => rule.dataScope !== DATA_SCOPES.SELF)),
  );
  const action = useDialogFormAction(onClose);
  const defaults: z.input<typeof validation> = {
    scopeType: editing?.scopeType ?? available[0]!.value,
    scopeId: editing?.scopeId ?? null,
    metricCode: editing?.metricCode ?? "ai.requests",
    period: editing?.period ?? "minute",
    limit: editing?.limit ?? null,
  };
  const form = useAdminForm({
    defaultValues: defaults,
    ...formValidation(validation),
    onSubmit: async ({ value }) => {
      const { scopeType, metricCode, period, limit } = value;
      if (limit === null) return;
      const options = {
        fallbackError: t("saveFailed"),
        successMessage: t("saved"),
        invalidateKeys: INVALIDATE_SCOPES.metering,
      };
      if (editing)
        await action.run(
          (api) =>
            api.PATCH("/api/metering/quotas/{id}", {
              params: { path: { id: editing.id } },
              body: { limit },
            }),
          options,
        );
      else {
        const scopeId = scopeType === "global" ? "*" : value.scopeId!.trim();
        await action.run(
          (api) =>
            api.POST("/api/metering/quotas", {
              body: { scopeType, scopeId, metricCode, period, limit },
            }),
          options,
        );
      }
    },
  });
  return (
    <form.AppForm>
      <form.Dialog
        description={
          editing
            ? [target(editing), names[editing.metricCode], periodLabel(editing.period)].join(" · ")
            : undefined
        }
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        open
        submitLabel={common("save")}
        submitPendingLabel={common("submitting")}
        title={editing ? t("edit") : t("add")}
      >
        {!editing && (
          <>
            <form.AppField
              listeners={{
                onChange: ({ value }) =>
                  form.setFieldValue("scopeId", value === "agent" ? "" : null),
              }}
              name="scopeType"
            >
              {(field) => <field.Segmented fullWidth items={available} label={t("scope")} />}
            </form.AppField>
            <form.Subscribe selector={(state) => state.values.scopeType}>
              {(scope) =>
                scope === "global" ? null : (
                  <form.AppField name="scopeId">
                    {(field) =>
                      scope === "agent" ? (
                        <field.Text label={t("agentId")} maxLength={128} required />
                      ) : (
                        <field.AsyncCombobox
                          immediate
                          key={scope}
                          label={t("target")}
                          loadOptions={async (keyword, { signal }) => {
                            const { data, error, response } = await apiFetchClient.GET(
                              "/api/metering/targets",
                              { params: { query: { scopeType: scope, keyword } }, signal },
                            );
                            if (error) throw ApiHttpError.fromPayload(response, error);
                            return data.map(({ id, name }) => ({ value: id, label: name }));
                          }}
                          placeholder={t("search")}
                          required
                        />
                      )
                    }
                  </form.AppField>
                )
              }
            </form.Subscribe>
            <form.AppField name="metricCode">
              {(field) => <field.Segmented fullWidth items={metricOptions} label={t("metric")} />}
            </form.AppField>
            <form.AppField name="period">
              {(field) => <field.Select items={periodOptions} label={t("period")} />}
            </form.AppField>
          </>
        )}
        <form.Subscribe selector={(state) => state.values.period}>
          {(period) => (
            <form.AppField name="limit">
              {(field) => (
                <field.Number
                  description={period === "monthCost" ? t("moneyHelp") : undefined}
                  format={INTEGER_NUMBER_FORMAT}
                  label={t(period === "monthCost" ? "money" : "limit")}
                  max={Number.MAX_SAFE_INTEGER}
                  min={1}
                  required
                  step={1}
                />
              )}
            </form.AppField>
          )}
        </form.Subscribe>
      </form.Dialog>
    </form.AppForm>
  );
}
