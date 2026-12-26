import { type AgentAuthContext, defineAgentTool, redactChatText } from "@tenson/agent/server";
import { schema } from "@tenson/db";
import {
  createNoticeDraftProposal,
  extractRichTextPlainText,
  JOB_LOG_STATUS_VALUES,
  JOB_LOG_STATUSES,
  NOTICE_STATUS_VALUES,
  NOTICE_STATUSES,
  NOTICE_TYPE_VALUES,
  NOTICE_TYPES,
  noticeDraftResultMetadataSchema,
  PERMISSIONS,
  type PermissionCode,
  plainTextToRichTextDoc,
  redactSensitiveData,
  SCHEDULED_JOB_STATUS_VALUES,
  scheduledJobRunProposal,
  scheduledJobRunResultMetadataSchema,
  updateNoticeDraftProposal,
} from "@tenson/shared";
import { DEFAULT_REGIONAL_PREFERENCES } from "@tenson/shared/i18n";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { DomainError } from "../../../lib/errors";
import { runWithAuditContext } from "../../../middlewares/audit";
import { createNoticeService } from "../../notices/service";
import type { AgentServices } from "../chat/runtime";
import { requireToolPrincipal } from "../policy/principal";

const scheduledJobRunGuidance = (mode: string) =>
  mode === "chat"
    ? "For Scheduled Job runs, look up the job via listScheduledJobs first and propose triggerScheduledJobRun with its exact jobId and jobName. Never claim execution before approval."
    : undefined;
const noticeDraftGuidance = (mode: string) =>
  mode === "chat"
    ? "For Notice drafts, createNoticeDraft and updateNoticeDraft only manage draft or revoked Notices and never publish automatically; look up updatedAt and current fields via getNoticeDetail before proposing updateNoticeDraft with noticeId, expectedUpdatedAt, currentTitle, currentNoticeType, and currentContent. Never claim execution before approval."
    : undefined;

const MAX_PAGE = 20;
const MAX_PAGE_SIZE = 20;
const DEFAULT_PAGE_SIZE = 10;
const MAX_SUMMARY_CHARS = 500;
const MAX_NOTICE_CONTENT_CHARS = 4_000;

const paginationInput = {
  page: z.int().min(1).max(MAX_PAGE).default(1),
  pageSize: z.int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
};

function redactBoundedText(value: string | null | undefined, maxChars: number): string | null {
  if (!value) return null;
  const redacted = redactChatText(value).trim();
  if (!redacted) return null;
  return redacted.length > maxChars ? `${redacted.slice(0, maxChars).trimEnd()}…` : redacted;
}

export function jobNoticeTools(runtime: AgentServices) {
  const { db } = runtime;
  const jobsService = runtime.jobsModule.service;
  const noticeService = createNoticeService(db, runtime.eventHub);

  const actor = (auth: AgentAuthContext, permission: PermissionCode) =>
    requireToolPrincipal(runtime, auth, permission);

  const listScheduledJobs = defineAgentTool({
    name: "listScheduledJobs",
    description:
      "List Scheduled Jobs with status, schedule, and next trigger time. Returns bounded, redacted summaries.",
    permission: PERMISSIONS.MONITOR_JOB_LIST,
    lazy: true,
    cache: true,
    riskLevel: "read",
    inputSchema: z.strictObject({
      ...paginationInput,
      keyword: z.string().trim().max(100).optional(),
      jobGroup: z.string().trim().max(50).optional(),
      status: z.enum(SCHEDULED_JOB_STATUS_VALUES).optional(),
    }),
  }).server(async (input, { context }) => {
    await actor(context, PERMISSIONS.MONITOR_JOB_LIST);
    const locale = context.preferences?.locale ?? DEFAULT_REGIONAL_PREFERENCES.locale;
    const result = await jobsService.listJobs(
      {
        ...input,
        page: input.page ?? 1,
        pageSize: input.pageSize ?? DEFAULT_PAGE_SIZE,
        sortBy: "updatedAt",
        sortOrder: "desc",
      },
      locale,
    );
    return {
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      items: result.items.map((job) => ({
        id: job.id,
        name: redactBoundedText(job.name, 128) ?? job.name,
        jobGroup: job.jobGroup,
        handlerKey: job.handlerKey,
        handlerName: job.handlerName,
        cronExpression: job.cronExpression,
        status: job.status,
        retryAttempts: job.retryAttempts,
        timeoutMs: job.timeoutMs,
        nextRunAt: job.nextRunAt,
        remark: redactBoundedText(job.remark, MAX_SUMMARY_CHARS),
        payload: job.payload ? redactSensitiveData(job.payload) : null,
        updatedAt: job.updatedAt,
      })),
    };
  });

  const listFailedJobLogs = defineAgentTool({
    name: "listFailedJobLogs",
    description:
      "List recent Scheduled Job execution logs (defaults to failed runs). Returns bounded, redacted summaries without raw error stacks.",
    permission: PERMISSIONS.MONITOR_JOB_LOG_LIST,
    lazy: true,
    cache: true,
    riskLevel: "read",
    inputSchema: z.strictObject({
      ...paginationInput,
      jobId: z.int().positive().optional(),
      handlerKey: z.string().trim().max(64).optional(),
      status: z.enum(JOB_LOG_STATUS_VALUES).default(JOB_LOG_STATUSES.FAILED),
    }),
  }).server(async (input, { context }) => {
    await actor(context, PERMISSIONS.MONITOR_JOB_LOG_LIST);
    const result = await jobsService.listJobLogs({
      ...input,
      page: input.page ?? 1,
      pageSize: input.pageSize ?? DEFAULT_PAGE_SIZE,
      status: input.status ?? JOB_LOG_STATUSES.FAILED,
    });
    return {
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      items: result.items.map((log) => ({
        id: log.id,
        jobId: log.jobId,
        jobName: log.jobName ? redactBoundedText(log.jobName, 128) : null,
        jobGroup: log.jobGroup,
        handlerKey: log.handlerKey,
        triggerType: log.triggerType,
        status: log.status,
        durationMs: log.durationMs,
        resultSummary: redactBoundedText(log.resultSummary, MAX_SUMMARY_CHARS),
        startedAt: log.startedAt,
        finishedAt: log.finishedAt,
      })),
    };
  });

  const listNotices = defineAgentTool({
    name: "listNotices",
    description:
      "Search Notices (draft, published, or revoked) for administration. Returns bounded, redacted summaries.",
    permission: PERMISSIONS.SYSTEM_NOTICE_LIST,
    lazy: true,
    cache: true,
    riskLevel: "read",
    inputSchema: z.strictObject({
      ...paginationInput,
      keyword: z.string().trim().max(100).optional(),
      noticeType: z.enum(NOTICE_TYPE_VALUES).optional(),
      status: z.enum(NOTICE_STATUS_VALUES).optional(),
    }),
  }).server(async (input, { context }) => {
    await actor(context, PERMISSIONS.SYSTEM_NOTICE_LIST);
    const result = await noticeService.listAdmin({
      ...input,
      page: input.page ?? 1,
      pageSize: input.pageSize ?? DEFAULT_PAGE_SIZE,
      sortBy: "updatedAt",
      sortOrder: "desc",
    });
    return {
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      items: result.items.map((notice) => ({
        id: notice.id,
        title: redactBoundedText(notice.title, 200) ?? notice.title,
        noticeType: notice.noticeType,
        status: notice.status,
        publicationNumber: notice.publicationNumber,
        publishedAt: notice.publishedAt,
        updatedAt: notice.updatedAt,
        readCount: notice.readCount,
        excerpt: redactBoundedText(extractRichTextPlainText(notice.content), MAX_SUMMARY_CHARS),
      })),
    };
  });

  const getNoticeDetail = defineAgentTool({
    name: "getNoticeDetail",
    description:
      "Read a single Notice detail (including exact updatedAt for draft updates). Content is returned as redacted plain text.",
    permission: PERMISSIONS.SYSTEM_NOTICE_LIST,
    lazy: true,
    cache: true,
    riskLevel: "read",
    inputSchema: z.strictObject({ id: z.int().positive() }),
  }).server(async ({ id }, { context }) => {
    await actor(context, PERMISSIONS.SYSTEM_NOTICE_LIST);
    const notice = await noticeService.getAdminById(id);
    return {
      id: notice.id,
      title: redactBoundedText(notice.title, 200) ?? notice.title,
      noticeType: notice.noticeType,
      status: notice.status,
      publicationNumber: notice.publicationNumber,
      publishedAt: notice.publishedAt,
      updatedAt: notice.updatedAt,
      readCount: notice.readCount,
      content:
        redactBoundedText(extractRichTextPlainText(notice.content), MAX_NOTICE_CONTENT_CHARS) ?? "",
    };
  });

  const triggerScheduledJobRun = defineAgentTool({
    ...scheduledJobRunProposal,
    permission: PERMISSIONS.MONITOR_JOB_RUN,
    riskLevel: "write",
    auditAction: "monitor:job:run",
    promptGuidance: scheduledJobRunGuidance,
    resultMetadataSchema: scheduledJobRunResultMetadataSchema,
    async authorizeApproval(auth, args, original) {
      const target = scheduledJobRunProposal.inputSchema.parse(args);
      const proposed = scheduledJobRunProposal.inputSchema.parse(original);
      if (
        target.jobId !== proposed.jobId ||
        target.jobName !== proposed.jobName ||
        target.jobGroup !== proposed.jobGroup ||
        target.handlerKey !== proposed.handlerKey
      ) {
        return false;
      }
      try {
        await actor(auth, PERMISSIONS.MONITOR_JOB_RUN);
        const [job] = await db
          .select({ id: schema.sysJobs.id })
          .from(schema.sysJobs)
          .where(eq(schema.sysJobs.id, target.jobId))
          .limit(1);
        return Boolean(job);
      } catch (error) {
        if (error instanceof DomainError) return false;
        throw error;
      }
    },
  }).server(async (input, { context, toolCallId, setResultMetadata }) => {
    await actor(context, PERMISSIONS.MONITOR_JOB_RUN);
    const locale = context.preferences?.locale ?? DEFAULT_REGIONAL_PREFERENCES.locale;
    const { result, diff } = await runWithAuditContext(() =>
      jobsService.triggerManualRun(input.jobId, locale),
    );
    const meta = diff?.meta && typeof diff.meta === "object" ? diff.meta : {};
    context.recordCommitted?.(toolCallId!, {
      meta: {
        ...meta,
        ...(input.reason ? { reason: redactChatText(input.reason) } : {}),
      },
    });
    setResultMetadata?.({
      jobId: result.jobId,
      jobName: input.jobName,
      bullJobId: result.bullJobId,
    });
    return {
      queued: result.queued,
      jobId: result.jobId,
      jobName: input.jobName,
      bullJobId: result.bullJobId,
    };
  });

  const createNoticeDraft = defineAgentTool({
    ...createNoticeDraftProposal,
    permission: PERMISSIONS.SYSTEM_NOTICE_CREATE,
    riskLevel: "write",
    auditAction: "system:notice:create",
    promptGuidance: noticeDraftGuidance,
    resultMetadataSchema: noticeDraftResultMetadataSchema,
    async authorizeApproval(auth, args) {
      createNoticeDraftProposal.inputSchema.parse(args);
      try {
        await actor(auth, PERMISSIONS.SYSTEM_NOTICE_CREATE);
        return true;
      } catch (error) {
        if (error instanceof DomainError) return false;
        throw error;
      }
    },
  }).server(async (input, { context, toolCallId, setResultMetadata }) => {
    const snapshot = await actor(context, PERMISSIONS.SYSTEM_NOTICE_CREATE);
    const { result, diff } = await runWithAuditContext(() =>
      noticeService.create(
        {
          title: input.title,
          noticeType: input.noticeType ?? NOTICE_TYPES.NOTICE,
          content: plainTextToRichTextDoc(input.content),
        },
        snapshot.userId,
      ),
    );
    context.recordCommitted?.(toolCallId!, {
      before: diff?.before ?? null,
      after: diff?.after,
    });
    setResultMetadata?.({
      noticeId: result.id,
      title: result.title,
      status: result.status,
    });
    return {
      noticeId: result.id,
      title: result.title,
      noticeType: result.noticeType,
      status: result.status,
      updatedAt: result.updatedAt,
    };
  });

  const updateNoticeDraft = defineAgentTool({
    ...updateNoticeDraftProposal,
    permission: PERMISSIONS.SYSTEM_NOTICE_UPDATE,
    riskLevel: "write",
    auditAction: "system:notice:update",
    promptGuidance: noticeDraftGuidance,
    resultMetadataSchema: noticeDraftResultMetadataSchema,
    async authorizeApproval(auth, args, original) {
      const target = updateNoticeDraftProposal.inputSchema.parse(args);
      const proposed = updateNoticeDraftProposal.inputSchema.parse(original);
      if (
        target.noticeId !== proposed.noticeId ||
        target.expectedUpdatedAt !== proposed.expectedUpdatedAt ||
        target.currentTitle !== proposed.currentTitle ||
        target.currentNoticeType !== proposed.currentNoticeType ||
        target.currentContent !== proposed.currentContent
      ) {
        return false;
      }
      try {
        await actor(auth, PERMISSIONS.SYSTEM_NOTICE_UPDATE);
        const existing = await noticeService.getAdminById(target.noticeId);
        return (
          existing.status !== NOTICE_STATUSES.PUBLISHED &&
          existing.updatedAt === target.expectedUpdatedAt
        );
      } catch (error) {
        if (error instanceof DomainError) return false;
        throw error;
      }
    },
  }).server(async (input, { context, toolCallId, setResultMetadata }) => {
    await actor(context, PERMISSIONS.SYSTEM_NOTICE_UPDATE);
    const { result, diff } = await runWithAuditContext(() =>
      noticeService.update(
        input.noticeId,
        {
          title: input.title,
          noticeType: input.noticeType ?? NOTICE_TYPES.NOTICE,
          content: plainTextToRichTextDoc(input.content),
        },
        input.expectedUpdatedAt,
      ),
    );
    context.recordCommitted?.(toolCallId!, {
      before: diff?.before,
      after: diff?.after,
    });
    setResultMetadata?.({
      noticeId: result.id,
      title: result.title,
      status: result.status,
    });
    return {
      noticeId: result.id,
      title: result.title,
      noticeType: result.noticeType,
      status: result.status,
      updatedAt: result.updatedAt,
    };
  });

  return {
    tools: [
      listScheduledJobs,
      listFailedJobLogs,
      listNotices,
      getNoticeDetail,
      triggerScheduledJobRun,
      createNoticeDraft,
      updateNoticeDraft,
    ],
  };
}
