import { z } from "@hono/zod-openapi";
import {
  DEFAULT_JOB_GROUP,
  DEFAULT_JOB_RETRY_ATTEMPTS,
  MAX_JOB_RETRY_ATTEMPTS,
  MAX_JOB_TIMEOUT_MS,
  MIN_JOB_TIMEOUT_MS,
  SCHEDULED_JOB_STATUS_VALUES,
  SCHEDULED_JOB_STATUSES,
} from "@workspace/shared";

export const scheduledJobStatusSchema = z.enum(SCHEDULED_JOB_STATUS_VALUES);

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
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("ScheduledJobItem");

export type ScheduledJobItemDto = z.infer<typeof scheduledJobItemSchema>;

export const listScheduledJobsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().trim().max(100).optional(),
  jobGroup: z.string().trim().max(50).optional(),
  status: scheduledJobStatusSchema.optional(),
  handlerKey: z.string().trim().max(64).optional(),
  sortBy: z.enum(["id", "name", "updatedAt", "createdAt"]).default("updatedAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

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

export const createScheduledJobBodySchema = z
  .object({
    name: z.string().trim().min(1, "任务名称不能为空").max(100),
    jobGroup: z.string().trim().min(1).max(50).default(DEFAULT_JOB_GROUP),
    handlerKey: z.string().trim().min(1, "请选择处理器").max(64),
    cronExpression: z.string().trim().min(1, "请输入 Cron 表达式").max(100),
    payload: z.record(z.string(), z.unknown()).nullable().optional(),
    status: scheduledJobStatusSchema.default(SCHEDULED_JOB_STATUSES.ENABLED),
    retryAttempts: z
      .number()
      .int()
      .min(1)
      .max(MAX_JOB_RETRY_ATTEMPTS)
      .default(DEFAULT_JOB_RETRY_ATTEMPTS),
    timeoutMs: z
      .number()
      .int()
      .min(MIN_JOB_TIMEOUT_MS)
      .max(MAX_JOB_TIMEOUT_MS)
      .nullable()
      .optional(),
    remark: z.string().trim().max(500).nullable().optional(),
  })
  .openapi("CreateScheduledJobBody");

export const updateScheduledJobBodySchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    jobGroup: z.string().trim().min(1).max(50).optional(),
    handlerKey: z.string().trim().min(1).max(64).optional(),
    cronExpression: z.string().trim().min(1).max(100).optional(),
    payload: z.record(z.string(), z.unknown()).nullable().optional(),
    status: scheduledJobStatusSchema.optional(),
    retryAttempts: z.number().int().min(1).max(MAX_JOB_RETRY_ATTEMPTS).optional(),
    timeoutMs: z
      .number()
      .int()
      .min(MIN_JOB_TIMEOUT_MS)
      .max(MAX_JOB_TIMEOUT_MS)
      .nullable()
      .optional(),
    remark: z.string().trim().max(500).nullable().optional(),
  })
  .openapi("UpdateScheduledJobBody");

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
