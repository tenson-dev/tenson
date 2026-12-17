import { z } from "@hono/zod-openapi";
import { METRIC_CODES, QUOTA_PERIODS, QUOTA_SCOPES } from "@workspace/metering";
import { validationMessage } from "@workspace/shared";

import { paginationQueryFields } from "../../lib/list-query";

const metricCode = z.enum(METRIC_CODES);
const scopeType = z.enum(QUOTA_SCOPES);
const period = z.enum(QUOTA_PERIODS);
const limit = z.int().positive();
const fields = { metricCode, scopeType, scopeId: z.string().trim().min(1).max(128), period, limit };
export const createQuotaSchema = z
  .strictObject(fields)
  .refine(
    ({ period, metricCode }) =>
      period !== "monthCost" || ["ai.requests", "ai.tokens", "eval.judge"].includes(metricCode),
    { path: ["metricCode"], message: validationMessage("validation.quotaCostMetric") },
  )
  .refine(
    ({ scopeType, scopeId }) => {
      if (scopeType === "global") return scopeId === "*";
      if (scopeType === "dept")
        return /^[1-9]\d*$/.test(scopeId) && Number.isSafeInteger(Number(scopeId));
      return scopeId !== "*";
    },
    { path: ["scopeId"], message: validationMessage("validation.quotaScopeId") },
  )
  .openapi("CreateQuota");
export const updateQuotaSchema = z.strictObject({ limit }).openapi("UpdateQuota");
export const quotaParamSchema = z.object({ id: z.coerce.number().int().positive() });
export const quotaSchema = z.object({ ...fields, id: z.int() }).openapi("Quota");
export const quotasQuerySchema = z.object({
  ...paginationQueryFields(),
  scopeType: scopeType.optional(),
  metricCode: metricCode.optional(),
});
export const quotasResponseSchema = z
  .object({
    items: z.array(quotaSchema.extend({ targetName: z.string().nullable() }).openapi("QuotaItem")),
    page: z.int(),
    pageSize: z.int(),
    total: z.int(),
  })
  .openapi("Quotas");
export const usageQuerySchema = z.object({
  metricCode: metricCode.default("api.requests"),
  days: z.coerce.number().int().min(1).max(366).default(30),
});
export const usageResponseSchema = z
  .object({
    items: z.array(
      z
        .object({
          deptId: z.int().nullable(),
          deptName: z.string().nullable(),
          daily: z.record(z.string(), z.string()),
          quantity: z.string(),
          costMicroUsd: z.string(),
        })
        .openapi("DepartmentUsage"),
    ),
    throughDay: z.iso.date(),
    quantity: z.string(),
    costMicroUsd: z.string(),
  })
  .openapi("UsageTotals");

export type CreateQuota = z.output<typeof createQuotaSchema>;
export type QuotasQuery = z.output<typeof quotasQuerySchema>;
export type UsageQuery = z.output<typeof usageQuerySchema>;
