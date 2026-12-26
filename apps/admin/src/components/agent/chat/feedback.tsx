import type { ApiComponents } from "@tenson/api-client";
import { feedbackTags } from "@tenson/shared";
import { FeedbackActions } from "@tenson/ui/ai-elements/feedback";
import { Button } from "@tenson/ui/components/button";
import { createContext, useContext, useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { useAdminForm } from "../../form/admin-form";
import { useAgentId } from "../shared/agent-context";
type Feedback = ApiComponents["schemas"]["AgentFeedback"];
export const FeedbackThread = createContext<string | null>(null);

function FeedbackForm({
  target,
  onSent,
}: {
  target: Pick<Feedback, "threadId" | "messageId" | "rating">;
  onSent: () => void;
}) {
  const t = useTranslations("shell.copilot.feedback");
  const agentId = useAgentId();
  const { pending, run } = useApiAction();
  const form = useAdminForm({
    defaultValues: { tags: [] as NonNullable<Feedback["tags"]>, comment: "" },
    onSubmit: async ({ value: { tags, comment } }) => {
      await run(
        (api) =>
          api.POST("/api/agents/{agentId}/feedback", {
            params: { path: { agentId } },
            body: {
              ...target,
              tags: tags.length ? tags : undefined,
              comment: comment.trim() || undefined,
            },
          }),
        { fallbackError: t("failed"), onSuccess: onSent },
      );
    },
  });
  return (
    <form.AppForm>
      <form.Form blocked={pending}>
        <fieldset disabled={pending} className="grid min-w-0 gap-3">
          {target.rating === "down" && (
            <form.AppField name="tags" listeners={{ onUnmount: () => form.resetField("tags") }}>
              {(field) => (
                <field.CheckboxGroup
                  label={t("issues")}
                  items={feedbackTags.map((value) => ({ value, label: t(value) }))}
                />
              )}
            </form.AppField>
          )}
          <form.AppField name="comment">
            {(field) => <field.Textarea label={t("comment")} maxLength={500} />}
          </form.AppField>
          <Button type="submit" size="sm" className="justify-self-start" disabled={pending}>
            {t("submit")}
          </Button>
        </fieldset>
      </form.Form>
    </form.AppForm>
  );
}

export function ReplyFeedback({ messageId }: { messageId: string }) {
  const threadId = useContext(FeedbackThread);
  const t = useTranslations("shell.copilot.feedback");
  const [rating, setRating] = useState<Feedback["rating"]>();
  const [sent, setSent] = useState(false);
  if (!threadId) return null;
  if (sent) return <output className="text-sm text-muted-foreground">{t("sent")}</output>;
  return (
    <>
      <FeedbackActions
        labels={{ up: t("up"), down: t("down") }}
        rating={rating}
        onChange={setRating}
      />
      {rating && (
        <div className="mt-1 basis-full rounded-xl border border-border/70 bg-muted/30 p-3">
          <FeedbackForm target={{ threadId, messageId, rating }} onSent={() => setSent(true)} />
        </div>
      )}
    </>
  );
}
