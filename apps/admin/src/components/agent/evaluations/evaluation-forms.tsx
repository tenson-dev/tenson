import type { ApiComponents } from "@tenson/api-client";
import { Button } from "@tenson/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useAdminForm, useDialogFormAction } from "../../form/admin-form";
import { useDraftLabel } from "./evaluation-version";

export type Dataset = ApiComponents["schemas"]["EvaluationDataset"];
type Options = ApiComponents["schemas"]["EvaluationDatasets"];
type Props = { options: Options; onClose: () => void };
function fields(item?: Dataset["cases"][number]) {
  return {
    id: item?.id ?? crypto.randomUUID(),
    name: item?.name ?? "",
    prompt: item?.prompt ?? "",
    expectedKeywords: item?.expectedKeywords?.join("\n") ?? "",
    forbiddenKeywords: item?.forbiddenKeywords?.join("\n") ?? "",
    referenceAnswer: item?.referenceAnswer ?? "",
    useJudge: item?.useJudge ?? true,
  };
}
function lines(value: string) {
  return value
    .split("\n")
    .map((word) => word.trim())
    .filter(Boolean);
}
const agents = (options: Options) =>
  options.agents.map((item) => ({ value: item.slug, label: item.name }));

export function DatasetSheet({ options, onClose, editing }: Props & { editing: Dataset | null }) {
  const t = useTranslations("agent.evaluations");
  const common = useTranslations("system.common");
  const action = useDialogFormAction(onClose);
  const required = z.string().trim().min(1, t("required"));
  const [defaultValues] = useState(() => ({
    name: editing?.name ?? "",
    description: editing?.description ?? "",
    agentSlug: editing?.agentSlug ?? "",
    cases: editing?.cases.map(fields) ?? [fields()],
  }));
  const form = useAdminForm({
    defaultValues,
    onSubmit: async ({ value }) => {
      const body = {
        ...value,
        agentSlug: value.agentSlug || null,
        cases: value.cases.map((item) => ({
          ...item,
          expectedKeywords: lines(item.expectedKeywords),
          forbiddenKeywords: lines(item.forbiddenKeywords),
          referenceAnswer: item.referenceAnswer.trim() || undefined,
          useJudge: !!item.referenceAnswer.trim() && item.useJudge,
        })),
      };
      const messages = {
        fallbackError: t("saveFailed"),
        successMessage: t("saved"),
        invalidateKeys: INVALIDATE_SCOPES.evaluations,
      };
      if (editing)
        await action.run(
          (api) =>
            api.PUT("/api/agents/evaluations/datasets/{id}", {
              params: { path: { id: editing.id } },
              body,
            }),
          messages,
        );
      else
        await action.run((api) => api.POST("/api/agents/evaluations/datasets", { body }), messages);
    },
  });
  return (
    <form.AppForm>
      <form.Sheet
        title={t(editing ? "edit" : "create")}
        onClose={onClose}
        submitLabel={common("save")}
      >
        <form.AppField name="name" validators={{ onChange: required }}>
          {(field) => <field.Text label={t("datasetName")} required maxLength={128} />}
        </form.AppField>
        <form.AppField name="description">
          {(field) => <field.Textarea label={t("description")} maxLength={1024} rows={2} />}
        </form.AppField>
        <form.AppField name="agentSlug">
          {(field) => (
            <field.Select
              label={t("defaultAgent")}
              items={[{ value: "", label: t("none") }, ...agents(options)]}
            />
          )}
        </form.AppField>
        <form.Field name="cases" mode="array">
          {(array) => (
            <div className="space-y-4">
              {array.state.value.map((item, i) => (
                <fieldset className="grid min-w-0 gap-3 rounded-xl border p-4" key={item.id}>
                  <legend className="px-1 text-sm font-medium">
                    {t("caseIndex", { index: i + 1 })}
                  </legend>
                  <form.AppField name={`cases[${i}].name`} validators={{ onChange: required }}>
                    {(field) => <field.Text label={t("caseName")} required maxLength={128} />}
                  </form.AppField>
                  <form.AppField name={`cases[${i}].prompt`} validators={{ onChange: required }}>
                    {(field) => (
                      <field.Textarea label={t("prompt")} required maxLength={8192} rows={3} />
                    )}
                  </form.AppField>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(["expectedKeywords", "forbiddenKeywords"] as const).map((key) => (
                      <form.AppField key={key} name={`cases[${i}].${key}`}>
                        {(field) => (
                          <field.Textarea label={t(key)} placeholder={t("perLine")} rows={2} />
                        )}
                      </form.AppField>
                    ))}
                  </div>
                  <form.AppField name={`cases[${i}].referenceAnswer`}>
                    {(field) => <field.Textarea label={t("reference")} maxLength={8192} rows={2} />}
                  </form.AppField>
                  <form.AppField name={`cases[${i}].useJudge`}>
                    {(field) => <field.Switch label={t("useJudge")} />}
                  </form.AppField>
                  {array.state.value.length > 1 && (
                    <Button
                      className="justify-self-end"
                      variant="ghost"
                      size="sm"
                      type="button"
                      onClick={() => array.removeValue(i)}
                    >
                      {t("removeCase")}
                    </Button>
                  )}
                </fieldset>
              ))}
              <Button
                type="button"
                variant="outline"
                disabled={array.state.value.length >= 100}
                onClick={() => array.pushValue(fields())}
              >
                {t("addCase")}
              </Button>
            </div>
          )}
        </form.Field>
      </form.Sheet>
    </form.AppForm>
  );
}

export function RegressionDialog({ options, onClose, dataset }: Props & { dataset: Dataset }) {
  const t = useTranslations("agent.evaluations");
  const action = useDialogFormAction(onClose);
  const draftLabel = useDraftLabel();
  const targets = agents(options);
  const initial = targets.find((item) => item.value === dataset.agentSlug)?.value ?? null;
  function versions(slug: string | null) {
    const agent = options.agents.find((item) => item.slug === slug);
    if (!agent) return [];
    const items = agent.versionNumbers.map((number) => ({
      value: String(number),
      label:
        number === agent.publishedVersionNumber ? t("currentVersion", { number }) : `v${number}`,
    }));
    if (agent.hasDraft)
      items.push({ value: "draft", label: draftLabel(agent.publishedVersionNumber) });
    return items;
  }
  const form = useAdminForm({
    defaultValues: {
      agentSlug: initial,
      version: versions(initial)[0]?.value ?? null,
      modelId: "",
    },
    onSubmit: async ({ value }) => {
      if (!value.agentSlug || !value.version) return;
      const body = {
        agentSlug: value.agentSlug,
        modelId: value.modelId || null,
        ...(value.version === "draft"
          ? { target: "draft" as const }
          : { versionNumber: Number(value.version) }),
      };
      await action.run(
        (api) =>
          api.POST("/api/agents/evaluations/datasets/{id}/runs", {
            params: { path: { id: dataset.id } },
            body,
          }),
        {
          fallbackError: t("runFailed"),
          successMessage: t("queued"),
          invalidateKeys: INVALIDATE_SCOPES.evaluations,
        },
      );
    },
  });
  return (
    <form.AppForm>
      <form.Dialog
        open
        title={t("trigger")}
        description={t("boundary")}
        submitLabel={t("start")}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <form.AppField
          name="agentSlug"
          listeners={{
            onChange: ({ value }) =>
              form.setFieldValue("version", versions(value)[0]?.value ?? null),
          }}
          validators={{ onChange: z.string({ error: t("required") }).min(1, t("required")) }}
        >
          {(field) => (
            <field.Select
              required
              label={t("agent")}
              items={targets}
              placeholder={t("selectAgent")}
            />
          )}
        </form.AppField>
        <form.Subscribe selector={(state) => state.values.agentSlug}>
          {(slug) =>
            slug && (
              <form.AppField name="version">
                {(field) => <field.Select label={t("version")} items={versions(slug)} />}
              </form.AppField>
            )
          }
        </form.Subscribe>
        <form.AppField name="modelId">
          {(field) => (
            <field.Select
              label={t("candidate")}
              items={[
                { value: "", label: t("defaultModel") },
                ...options.models.map((m) => ({ value: m.id, label: m.displayName || m.id })),
              ]}
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}
