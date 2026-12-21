import { z } from "@hono/zod-openapi";
import {
  createScheduledJobTextFields,
  DEFAULT_JOB_GROUP,
  DEFAULT_JOB_RETRY_ATTEMPTS,
  JOB_LOG_STATUS_VALUES,
  JOB_TRIGGER_TYPE_VALUES,
  MAX_JOB_RETRY_ATTEMPTS,
  MAX_JOB_TIMEOUT_MS,
  MIN_JOB_TIMEOUT_MS,
  optionalRemarkInputSchema,
  SCHEDULED_JOB_STATUS_VALUES,
  SCHEDULED_JOB_STATUSES,
  validationMessage,
} from "@tenson/shared";

import { paginationQueryFields, sortOrderSchema } from "../../lib/list-query";

export const scheduledJobStatusSchema = z.enum(SCHEDULED_JOB_STATUS_VALUES);
export const jobTriggerTypeSchema = z.enum(JOB_TRIGGER_TYPE_VALUES);
export const jobLogStatusSchema = z.enum(JOB_LOG_STATUS_VALUES);

export const jobHandlerDescriptorSchema = z
  .object({
    handlerKey: z.string(),
    name: z.string(),
    description: z.string(),
    defaultPayload: z.record(z.string(), z.unknown()).nullable(),
    payloadHint: z.string(),
  })
  .openapi("JobHandlerDescriptor");

export const listJobHandlersResponseSchema = z
  .object({
    items: z.array(jobHandlerDescriptorSchema),
  })
  .openapi("ListJobHandlersResponse");

export const cronPreviewQuerySchema = z.object({
  expression: z.string().trim().min(1).max(100),
  count: z.coerce.number().int().min(1).max(10).default(5),
});

export const cronPreviewResponseSchema = z
  .object({
    valid: z.boolean(),
    normalized: z.string().nullable(),
    timezone: z.string(),
    nextRuns: z.array(z.string()),
    error: z.string().nullable(),
  })
  .openapi("CronPreviewResponse");

export const scheduledJobItemSchema = z
  .object({
    id: z.number().int().positive(),
    name: z.string(),
    jobGroup: z.string(),
    handlerKey: z.string(),
    builtinKey: z.string().nullable(),
    handlerName: z.string().nullable(),
    cronExpression: z.string(),
    payload: z.record(z.string(), z.unknown()).nullable(),
    status: scheduledJobStatusSchema,
    retryAttempts: z.number().int().positive(),
    timeoutMs: z.number().int().positive().nullable(),
    nextRunAt: z.string().nullable(),
    remark: z.string().nullable(),
    createdBy: z.string().nullable(),
    createdByName: z.string().nullable(),
    createdByArchived: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("ScheduledJobItem");

export type ScheduledJobItemDto = z.infer<typeof scheduledJobItemSchema>;

const userOption = z.object({ id: z.string(), name: z.string() });
export const agentJobOptionsSchema = z
  .object({
    agents: z.array(z.object({ slug: z.string(), name: z.string() })),
    serviceAccounts: z.array(userOption.extend({ agentSlugs: z.array(z.string()) })),
    recipients: z.array(userOption),
  })
  .openapi("AgentJobOptions");

export const scheduledJobOptionsResponseSchema = z
  .object({
    items: z.array(scheduledJobItemSchema.pick({ id: true, name: true, jobGroup: true })),
  })
  .openapi("ScheduledJobOptionsResponse");

export const listScheduledJobsQuerySchema = z.object({
  ...paginationQueryFields(),
  keyword: z.string().trim().max(100).optional(),
  jobGroup: z.string().trim().max(50).optional(),
  status: scheduledJobStatusSchema.optional(),
  handlerKey: z.string().trim().max(64).optional(),
  sortBy: z.enum(["id", "name", "updatedAt", "createdAt"]).default("updatedAt"),
  sortOrder: sortOrderSchema.default("desc"),
});

export type ListScheduledJobsInput = z.infer<typeof listScheduledJobsQuerySchema>;

export const listScheduledJobsResponseSchema = z
  .object({
    items: z.array(scheduledJobItemSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  })
  .openapi("ListScheduledJobsResponse");

export const jobIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const jobTextFields = createScheduledJobTextFields("validation.jobNameRequired");
const scheduledJobBodySchema = z.object({
  name: jobTextFields.name,
  jobGroup: jobTextFields.jobGroup,
  handlerKey: z.string().trim().min(1, validationMessage("validation.jobHandlerRequired")).max(64),
  cronExpression: jobTextFields.cronExpression,
  payload: z.record(z.string(), z.unknown()).nullable().optional(),
  status: scheduledJobStatusSchema,
  retryAttempts: z.number().int().min(1).max(MAX_JOB_RETRY_ATTEMPTS),
  timeoutMs: z.number().int().min(MIN_JOB_TIMEOUT_MS).max(MAX_JOB_TIMEOUT_MS).nullable().optional(),
  remark: optionalRemarkInputSchema,
});

export const createScheduledJobBodySchema = scheduledJobBodySchema
  .extend({
    jobGroup: scheduledJobBodySchema.shape.jobGroup.default(DEFAULT_JOB_GROUP),
    status: scheduledJobBodySchema.shape.status.default(SCHEDULED_JOB_STATUSES.ENABLED),
    retryAttempts: scheduledJobBodySchema.shape.retryAttempts.default(DEFAULT_JOB_RETRY_ATTEMPTS),
  })
  .openapi("CreateScheduledJobBody");

export type CreateScheduledJobInput = z.infer<typeof createScheduledJobBodySchema>;

// Zod applies defaults inside optional fields. PATCH omissions must preserve stored job settings.
export const updateScheduledJobBodySchema = scheduledJobBodySchema
  .partial()
  .openapi("UpdateScheduledJobBody");

export type UpdateScheduledJobInput = z.infer<typeof updateScheduledJobBodySchema>;

export const toggleScheduledJobStatusBodySchema = z
  .object({
    status: scheduledJobStatusSchema,
  })
  .openapi("ToggleScheduledJobStatusBody");

export const deleteScheduledJobResponseSchema = z
  .object({
    deleted: z.boolean(),
    id: z.number().int().positive(),
  })
  .openapi("DeleteScheduledJobResponse");

export const triggerJobRunResponseSchema = z
  .object({
    queued: z.boolean(),
    jobId: z.number().int().positive(),
    bullJobId: z.string(),
    triggerType: jobTriggerTypeSchema,
  })
  .openapi("TriggerJobRunResponse");

export const jobLogIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const jobLogItemSchema = z
  .object({
    id: z.number().int().positive(),
    jobId: z.number().int().positive(),
    jobName: z.string().nullable(),
    jobGroup: z.string().nullable(),
    handlerKey: z.string(),
    triggerType: jobTriggerTypeSchema,
    status: jobLogStatusSchema,
    durationMs: z.number().int().nonnegative().nullable(),
    resultSummary: z.string().nullable(),
    startedAt: z.string(),
    finishedAt: z.string().nullable(),
  })
  .openapi("JobLogItem");

export type JobLogItemDto = z.infer<typeof jobLogItemSchema>;

export const jobLogDetailSchema = jobLogItemSchema
  .extend({
    runId: z.string().nullable(),
    threadId: z.string().nullable(),
    errorStack: z.string().nullable(),
  })
  .openapi("JobLogDetail");

export type JobLogDetailDto = z.infer<typeof jobLogDetailSchema>;

export const listJobLogsQuerySchema = z.object({
  ...paginationQueryFields(),
  jobId: z.coerce.number().int().positive().optional(),
  handlerKey: z.string().trim().max(64).optional(),
  triggerType: jobTriggerTypeSchema.optional(),
  status: jobLogStatusSchema.optional(),
  keyword: z.string().trim().max(100).optional(),
  startedFrom: z.iso.datetime({ offset: true }).optional(),
  startedTo: z.iso.datetime({ offset: true }).optional(),
  startedBefore: z.iso.datetime({ offset: true }).optional(),
});

export type ListJobLogsInput = z.infer<typeof listJobLogsQuerySchema>;

export const listJobLogsResponseSchema = z
  .object({
    items: z.array(jobLogItemSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  })
  .openapi("ListJobLogsResponse");

export type ListJobLogsDto = z.infer<typeof listJobLogsResponseSchema>;
