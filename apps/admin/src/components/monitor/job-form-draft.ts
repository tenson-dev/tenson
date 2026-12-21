import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import {
  AGENT_JOB_HANDLER,
  agentJobPayloadSchema,
  type AgentJobPayload,
  createScheduledJobTextFields,
  CRON_PRESETS,
  DEFAULT_JOB_GROUP,
  DEFAULT_JOB_RETRY_ATTEMPTS,
  isPlainRecord,
  MAX_JOB_RETRY_ATTEMPTS,
  MAX_JOB_TIMEOUT_MS,
  MIN_JOB_TIMEOUT_MS,
  remarkFieldSchema,
  SCHEDULED_JOB_STATUS_VALUES,
  SCHEDULED_JOB_STATUSES,
  validationMessage,
} from "@tenson/shared";
import { useEffect, useState } from "react";
import { z } from "zod";

import { clampInteger, clampOptionalInteger } from "../../lib/sort-order";
import { formValidation, useAdminForm } from "../admin-form";

export type ScheduledJobItem = ApiComponents["schemas"]["ScheduledJobItem"];
export type JobHandlerDescriptor = ApiComponents["schemas"]["JobHandlerDescriptor"];

const payloadSchema = z.string().transform((raw, context) => {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(trimmed);
  } catch {
    context.addIssue({ code: "custom", message: validationMessage("validation.jobPayloadJson") });
    return z.NEVER;
  }

  if (!isPlainRecord(payload)) {
    context.addIssue({ code: "custom", message: validationMessage("validation.jobPayloadObject") });
    return z.NEVER;
  }
  return payload;
});

const jobTextFields = createScheduledJobTextFields("validation.jobNamePrompt");
function agentValues(payload?: AgentJobPayload) {
  const { notice, webhook, email } = payload?.delivery ?? {};
  return {
    agentSlug: payload?.agentSlug ?? "",
    serviceAccountId: payload?.serviceAccountId ?? "",
    prompt: payload?.prompt ?? "",
    notice: {
      enabled: !!notice?.enabled,
      recipientUserIds: notice?.recipientUserIds ?? [],
      title: notice?.title ?? "",
    },
    email: {
      enabled: !!email?.enabled,
      recipientUserIds: email?.recipientUserIds ?? [],
      subject: email?.subject ?? "",
    },
    webhook: { enabled: !!webhook?.enabled },
  };
}

function agentPayload({
  agentSlug,
  serviceAccountId,
  prompt,
  notice,
  email,
  webhook,
}: ReturnType<typeof agentValues>) {
  const delivery = {
    ...(notice.enabled && { notice: { ...notice, title: notice.title.trim() || undefined } }),
    ...(email.enabled && { email: { ...email, subject: email.subject.trim() || undefined } }),
    ...(webhook.enabled && { webhook }),
  };
  return { agentSlug, serviceAccountId, prompt, ...(Object.keys(delivery).length && { delivery }) };
}

const jobFormDraftSchema = z
  .object({
    name: jobTextFields.name,
    jobGroup: jobTextFields.jobGroup,
    handlerKey: z.string().min(1),
    cronExpression: jobTextFields.cronExpression,
    payloadText: z.string(),
    agent: z.custom<ReturnType<typeof agentValues>>(),
    status: z.enum(SCHEDULED_JOB_STATUS_VALUES),
    retryAttempts: z.number().nullable(),
    timeoutMs: z.number().nullable(),
    remark: remarkFieldSchema.trim(),
  })
  .transform(({ agent, payloadText, ...values }, ctx) => {
    const isAgent = values.handlerKey === AGENT_JOB_HANDLER;
    const parsed = isAgent
      ? agentJobPayloadSchema.safeParse(agentPayload(agent))
      : payloadSchema.safeParse(payloadText);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          code: "custom",
          message: issue.message,
          path: isAgent
            ? ["agent", ...issue.path.filter((k) => k !== "delivery")]
            : ["payloadText"],
        });
      }
      return z.NEVER;
    }
    return { ...values, payload: parsed.data };
  });

type JobFormDraft = z.input<typeof jobFormDraftSchema>;

function formatJobPayload(payload: JobHandlerDescriptor["defaultPayload"] | undefined): string {
  return payload ? JSON.stringify(payload, null, 2) : "";
}

export function reconcileJobHandler(
  draft: Pick<JobFormDraft, "handlerKey">,
  handlers: readonly JobHandlerDescriptor[],
  payloadEdited: boolean,
): (Pick<JobFormDraft, "handlerKey"> & Partial<Pick<JobFormDraft, "payloadText">>) | undefined {
  const handler = handlers[0];
  if (draft.handlerKey || !handler) return undefined;
  return {
    handlerKey: handler.handlerKey,
    ...(payloadEdited ? {} : { payloadText: formatJobPayload(handler.defaultPayload) }),
  };
}

export function buildJobFormInitialValues(
  editing: ScheduledJobItem | null,
  handlers: readonly JobHandlerDescriptor[],
): JobFormDraft {
  const initial: JobFormDraft = {
    name: editing?.name ?? "",
    jobGroup: editing?.jobGroup ?? DEFAULT_JOB_GROUP,
    handlerKey: editing?.handlerKey ?? "",
    cronExpression: editing?.cronExpression ?? CRON_PRESETS[1].expression,
    agent: agentValues(
      editing?.handlerKey === AGENT_JOB_HANDLER
        ? agentJobPayloadSchema.safeParse(editing.payload).data
        : undefined,
    ),
    payloadText:
      editing?.handlerKey === AGENT_JOB_HANDLER ? "" : formatJobPayload(editing?.payload),
    status: editing?.status ?? SCHEDULED_JOB_STATUSES.ENABLED,
    retryAttempts: editing?.retryAttempts ?? DEFAULT_JOB_RETRY_ATTEMPTS,
    // A null timeout in an existing Scheduled Job means it runs without a timeout.
    timeoutMs: editing ? editing.timeoutMs : 60_000,
    remark: editing?.remark ?? "",
  };
  return editing ? initial : { ...initial, ...reconcileJobHandler(initial, handlers, false) };
}

export function buildJobSubmitBody(
  draft: JobFormDraft,
): ApiComponents["schemas"]["CreateScheduledJobBody"] {
  const { payload, retryAttempts, timeoutMs, remark, ...values } = jobFormDraftSchema.parse(draft);
  return {
    ...values,
    payload,
    retryAttempts: clampInteger(
      retryAttempts,
      1,
      MAX_JOB_RETRY_ATTEMPTS,
      DEFAULT_JOB_RETRY_ATTEMPTS,
    ),
    timeoutMs: clampOptionalInteger(timeoutMs, MIN_JOB_TIMEOUT_MS, MAX_JOB_TIMEOUT_MS),
    remark: remark || null,
  };
}

export function useJobFormDraft(
  editing: ScheduledJobItem | null,
  handlers: readonly JobHandlerDescriptor[],
  save: (body: ReturnType<typeof buildJobSubmitBody>) => Promise<void>,
) {
  const [initial] = useState(() => buildJobFormInitialValues(editing, handlers));
  const form = useAdminForm({
    defaultValues: initial,
    ...formValidation(jobFormDraftSchema),
    onSubmit: ({ value }) => save(buildJobSubmitBody(value)),
  });
  const handlerKey = useSelector(form.store, (state) => state.values.handlerKey);
  const selectedHandler = handlers.find((handler) => handler.handlerKey === handlerKey);

  useEffect(() => {
    if (editing) return;
    const patch = reconcileJobHandler(
      { handlerKey: form.getFieldValue("handlerKey") },
      handlers,
      form.getFieldMeta("payloadText")?.isDirty ?? false,
    );
    if (!patch) return;
    // Materialize defaults in the form so validation and submission read the editor's exact values.
    if (patch.payloadText !== undefined) {
      form.setFieldValue("payloadText", patch.payloadText, { dontUpdateMeta: true });
    }
    form.setFieldValue("handlerKey", patch.handlerKey, { dontUpdateMeta: true });
  }, [editing, form, handlers]);

  function selectHandler(handlerKey: string) {
    form.setFieldValue("handlerKey", handlerKey);
    if (editing && handlerKey !== AGENT_JOB_HANDLER && editing.handlerKey !== AGENT_JOB_HANDLER)
      return;
    const handler = handlers.find((item) => item.handlerKey === handlerKey);
    form.setFieldValue("payloadText", formatJobPayload(handler?.defaultPayload), {
      dontUpdateMeta: true,
    });
  }

  return {
    form,
    handlerKey,
    selectedHandler,
    selectHandler,
    insertDefaultPayload: (payload: JobHandlerDescriptor["defaultPayload"]) =>
      form.setFieldValue("payloadText", formatJobPayload(payload)),
  };
}
