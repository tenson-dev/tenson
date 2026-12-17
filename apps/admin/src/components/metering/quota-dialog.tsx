import { DATA_SCOPES, validationMessage } from "@workspace/shared";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { apiFetchClient } from "../../lib/api";
import { ApiHttpError } from "../../lib/api-error";
import { useAuthz } from "../../lib/authz";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { INTEGER_NUMBER_FORMAT } from "../../lib/sort-order";
import { formValidation, useAdminForm, useDialogFormAction } from "../admin-form";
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
    message: validationMessage("validation.scaffoldFieldRequired"),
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
  const { names, target, scopeOptions, metricOptions, periodLabel } = useQuotaLabels();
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
    metricCode: editing?.metricCode ?? "api.requests",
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
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={editing ? t("edit") : t("add")}
        description={
          editing
            ? [
                target(editing),
                names[editing.metricCode],
                periodLabel(editing.metricCode, editing.period),
              ].join(" · ")
            : undefined
        }
        submitLabel={common("save")}
        submitPendingLabel={common("submitting")}
      >
        {!editing && (
          <>
            <form.AppField
              name="scopeType"
              listeners={{
                onChange: ({ value }) =>
                  form.setFieldValue("scopeId", value === "agent" ? "" : null),
              }}
            >
              {(field) => <field.Segmented fullWidth label={t("scope")} items={available} />}
            </form.AppField>
            <form.Subscribe selector={(state) => state.values.scopeType}>
              {(scope) =>
                scope === "global" ? null : (
                  <form.AppField name="scopeId">
                    {(field) =>
                      scope === "agent" ? (
                        <field.Text required label={t("agentId")} maxLength={128} />
                      ) : (
                        <field.AsyncCombobox
                          key={scope}
                          required
                          immediate
                          placeholder={t("search")}
                          label={t("target")}
                          loadOptions={async (keyword, { signal }) => {
                            const { data, error, response } = await apiFetchClient.GET(
                              "/api/metering/targets",
                              { params: { query: { scopeType: scope, keyword } }, signal },
                            );
                            if (error) throw ApiHttpError.fromPayload(response, error);
                            return data.map(({ id, name }) => ({ value: id, label: name }));
                          }}
                        />
                      )
                    }
                  </form.AppField>
                )
              }
            </form.Subscribe>
            <form.AppField
              name="metricCode"
              listeners={{
                onChange: ({ value }) => {
                  if (
                    value === "storage.bytes" ||
                    value === "export.rows" ||
                    form.getFieldValue("period") === "monthCost"
                  )
                    form.setFieldValue("period", "month");
                },
              }}
            >
              {(field) => <field.Select label={t("metric")} items={metricOptions} />}
            </form.AppField>
            <form.Subscribe selector={(state) => state.values.metricCode}>
              {(metric) => (
                <form.AppField name="period">
                  {(field) => (
                    <field.Select
                      label={t("period")}
                      items={periods
                        .filter(
                          (value) =>
                            value !== "monthCost" ||
                            ["ai.requests", "ai.tokens", "eval.judge"].includes(metric),
                        )
                        .map((value) => ({ value, label: periodLabel(metric, value) }))}
                    />
                  )}
                </form.AppField>
              )}
            </form.Subscribe>
          </>
        )}
        <form.Subscribe selector={(state) => state.values.period}>
          {(period) => (
            <form.AppField name="limit">
              {(field) => (
                <field.Number
                  label={t(period === "monthCost" ? "money" : "limit")}
                  required
                  min={1}
                  max={Number.MAX_SAFE_INTEGER}
                  step={1}
                  format={INTEGER_NUMBER_FORMAT}
                />
              )}
            </form.AppField>
          )}
        </form.Subscribe>
      </form.Dialog>
    </form.AppForm>
  );
}
