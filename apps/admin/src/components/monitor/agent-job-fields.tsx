import { useSelector } from "@tanstack/react-form";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { QueryErrorAlert } from "../query-error-alert";
import type { useJobFormDraft } from "./job-form-draft";

export function AgentJobFields({ form }: { form: ReturnType<typeof useJobFormDraft>["form"] }) {
  const t = useTranslations("operations.agentJob");
  const options = $api.useQuery("get", "/api/monitor/jobs/agent-options");
  const slug = useSelector(form.store, (state) => state.values.agent.agentSlug);
  const agents = options.data?.agents.map(({ slug, name }) => ({ label: name, value: slug })) ?? [];
  const accounts =
    options.data?.serviceAccounts
      .filter((account) => account.agentSlugs.includes(slug))
      .map(({ id, name }) => ({ label: name, value: id })) ?? [];
  const recipients =
    options.data?.recipients.map(({ id, name }) => ({ label: name, value: id })) ?? [];
  return (
    <>
      {options.isError && (
        <QueryErrorAlert message={t("error")} onRetry={() => void options.refetch()} />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <form.AppField name="agent.agentSlug">
          {(field) => (
            <field.Select
              required
              label={t("agent")}
              items={agents}
              value={field.state.value || null}
              placeholder={t("agent")}
              onValueChange={(value) => {
                if (value !== slug) {
                  field.handleChange(value);
                  form.setFieldValue("agent.serviceAccountId", "");
                }
              }}
            />
          )}
        </form.AppField>
        <form.AppField name="agent.serviceAccountId">
          {(field) => (
            <field.Select
              required
              label={t("account")}
              items={accounts}
              value={field.state.value || null}
              disabled={!slug}
              placeholder={t("account")}
            />
          )}
        </form.AppField>
      </div>
      <form.AppField name="agent.prompt">
        {(field) => (
          <field.Textarea label={t("prompt")} required maxLength={8000} className="min-h-28" />
        )}
      </form.AppField>
      <fieldset className="grid gap-3 rounded-xl border px-4 pb-4">
        <legend className="px-1 text-sm font-medium">{t("delivery")}</legend>
        {(["notice", "email", "webhook"] as const).map((channel) => (
          <form.AppField key={channel} name={`agent.${channel}.enabled`}>
            {(field) => (
              <div className="grid gap-3">
                <field.Switch
                  label={t(channel)}
                  description={channel === "webhook" && field.state.value ? t("event") : undefined}
                />
                {field.state.value && channel !== "webhook" && (
                  <>
                    <ScrollArea className="max-h-48 rounded-lg border p-3">
                      <form.AppField name={`agent.${channel}.recipientUserIds`}>
                        {(users) => (
                          <users.CheckboxGroup
                            required
                            items={recipients}
                            label={t("recipients")}
                          />
                        )}
                      </form.AppField>
                    </ScrollArea>
                    {channel === "notice" ? (
                      <form.AppField name="agent.notice.title">
                        {(title) => <title.Text label={t("title")} maxLength={200} />}
                      </form.AppField>
                    ) : (
                      <form.AppField name="agent.email.subject">
                        {(subject) => <subject.Text label={t("subject")} maxLength={200} />}
                      </form.AppField>
                    )}
                  </>
                )}
              </div>
            )}
          </form.AppField>
        ))}
      </fieldset>
    </>
  );
}
