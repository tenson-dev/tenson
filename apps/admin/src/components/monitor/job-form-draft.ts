import { useSelector } from "@tanstack/react-form";
import type { ApiComponents } from "@tenson/api-client";
import {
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

import { clampInteger, clampOptionalInteger } from "../../lib/table/sort-order";
import { formValidation, useAdminForm } from "../form/admin-form";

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
const jobFormDraftSchema = z
  .object({
    name: jobTextFields.name,
    jobGroup: jobTextFields.jobGroup,
    handlerKey: z.string().min(1),
    cronExpression: jobTextFields.cronExpression,
    payloadText: payloadSchema,
    status: z.enum(SCHEDULED_JOB_STATUS_VALUES),
    retryAttempts: z.number().nullable(),
    timeoutMs: z.number().nullable(),
    remark: remarkFieldSchema.trim(),
  })
  .transform(({ payloadText, ...values }) => ({ ...values, payload: payloadText }));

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
    payloadText: formatJobPayload(editing?.payload),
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
    if (editing) return;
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
