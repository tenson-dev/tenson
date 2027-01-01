import { z } from "zod";

import { NOTIFICATION_SEVERITIES } from "./notifications";
import { NOTICE_TYPE_VALUES } from "./system";

export const REALTIME_EVENT_TYPES = {
  CONNECTED: "connected",
  SESSION_REVOKED: "session.revoked",
  APPROVAL_CHANGED: "agent.approval.changed",
  NOTICE_PUBLISHED: "notice.published",
  NOTICE_REVOKED: "notice.revoked",
  NOTIFICATION_CREATED: "notification.created",
  NOTIFICATION_READ: "notification.read",
  EXPORT_COMPLETED: "export.completed",
  IMPORT_PROGRESS: "import.progress",
  IMPORT_COMPLETED: "import.completed",
  SERVER_SHUTDOWN: "server.shutdown",
} as const;

export type RealtimeEventType = (typeof REALTIME_EVENT_TYPES)[keyof typeof REALTIME_EVENT_TYPES];

export const REALTIME_EVENT_TYPE_VALUES = [
  REALTIME_EVENT_TYPES.CONNECTED,
  REALTIME_EVENT_TYPES.SESSION_REVOKED,
  REALTIME_EVENT_TYPES.APPROVAL_CHANGED,
  REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
  REALTIME_EVENT_TYPES.NOTICE_REVOKED,
  REALTIME_EVENT_TYPES.NOTIFICATION_CREATED,
  REALTIME_EVENT_TYPES.NOTIFICATION_READ,
  REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
  REALTIME_EVENT_TYPES.IMPORT_PROGRESS,
  REALTIME_EVENT_TYPES.IMPORT_COMPLETED,
  REALTIME_EVENT_TYPES.SERVER_SHUTDOWN,
] as const;

export const SESSION_REVOKE_REASONS = {
  SESSION_REVOKED: "session_revoked",
  ALL_SESSIONS_REVOKED: "all_sessions_revoked",
  USER_BANNED: "user_banned",
  USER_DELETED: "user_deleted",
} as const;

export const SESSION_REVOKE_REASON_VALUES = [
  SESSION_REVOKE_REASONS.SESSION_REVOKED,
  SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
  SESSION_REVOKE_REASONS.USER_BANNED,
  SESSION_REVOKE_REASONS.USER_DELETED,
] as const;

export type SessionRevokeReason = (typeof SESSION_REVOKE_REASON_VALUES)[number];

const nonEmptyStringSchema = z.string().refine((value) => value.trim().length > 0);

const safeDownloadUrlSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => {
    if (value.startsWith("/") && !value.startsWith("//")) {
      return true;
    }
    const parsed = URL.parse(value);
    return parsed !== null && (parsed.protocol === "http:" || parsed.protocol === "https:");
  });

export const realtimeConnectedPayloadSchema = z.object({
  sessionId: nonEmptyStringSchema,
  userId: nonEmptyStringSchema,
  connectedAt: nonEmptyStringSchema,
});

const sessionRevocationCopySchema = z.discriminatedUnion("messageKey", [
  z.object({
    messageKey: z.enum([
      "sessionRevocation.forced",
      "sessionRevocation.forcedAll",
      "sessionRevocation.ownDevice",
      "sessionRevocation.passwordChanged",
      "sessionRevocation.passwordReset",
      "sessionRevocation.mfaReset",
      "sessionRevocation.banned",
      "sessionRevocation.deleted",
      "sessionRevocation.operatorRevoked",
    ]),
  }),
  z.object({
    messageKey: z.literal("sessionRevocation.bannedWithReason"),
    messageParams: z.object({ reason: nonEmptyStringSchema }),
  }),
]);

const sessionRevocationEnvelopePayloadSchema = sessionRevocationCopySchema.and(
  z.object({
    reason: z.enum(SESSION_REVOKE_REASON_VALUES),
    sessionId: z.string().nullable().optional(),
    userId: z.string().nullable().optional(),
    revokedAt: nonEmptyStringSchema,
  }),
);

export const sessionRevokedPayloadSchema = sessionRevocationEnvelopePayloadSchema.and(
  z.object({ message: nonEmptyStringSchema }),
);

export const noticePublishedPayloadSchema = z.object({
  noticeId: z.number().int().positive(),
  publicationNumber: z.number().int().positive(),
  title: nonEmptyStringSchema,
  noticeType: z.enum(NOTICE_TYPE_VALUES),
  publishedAt: nonEmptyStringSchema,
});

export const noticeRevokedPayloadSchema = noticePublishedPayloadSchema.pick({
  noticeId: true,
  publicationNumber: true,
});

export const notificationCreatedPayloadSchema = z.strictObject({
  notificationId: nonEmptyStringSchema,
  topicKey: nonEmptyStringSchema,
  severity: z.enum(NOTIFICATION_SEVERITIES),
  title: nonEmptyStringSchema,
  silent: z.boolean(),
});

export const notificationReadPayloadSchema = z.discriminatedUnion("all", [
  z.strictObject({
    notificationId: nonEmptyStringSchema,
    all: z.literal(false),
    unreadCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    notificationId: z.null(),
    all: z.literal(true),
    unreadCount: z.number().int().nonnegative(),
  }),
]);

export const exportCompletedPayloadSchema = z.object({
  jobId: nonEmptyStringSchema,
  fileName: nonEmptyStringSchema,
  downloadUrl: safeDownloadUrlSchema,
  completedAt: nonEmptyStringSchema,
});

export const importProgressPayloadSchema = z.object({
  jobId: z.number().int().positive(),
  module: nonEmptyStringSchema,
  phase: z.enum(["validating", "committing"]),
  processedRows: z.number().int().nonnegative(),
  totalRows: z.number().int().nonnegative().nullable(),
  errorCount: z.number().int().nonnegative(),
  updatedAt: nonEmptyStringSchema,
});

export const importCompletedPayloadSchema = z.object({
  jobId: z.number().int().positive(),
  module: nonEmptyStringSchema,
  status: z.enum(["completed", "validation_failed", "failed"]),
  fileName: nonEmptyStringSchema,
  totalRows: z.number().int().nonnegative(),
  importedCount: z.number().int().nonnegative(),
  createdCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  failedRowCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  errorReportFileId: z.number().int().positive().nullable(),
  errorReportFileName: z.string().nullable(),
  errorReportUploadFailed: z.boolean(),
  message: z.string().nullable(),
  completedAt: nonEmptyStringSchema,
});

export const serverShutdownPayloadSchema = z.object({
  reason: nonEmptyStringSchema,
  retryAfterMs: z.number().int().min(0).optional(),
  shuttingDownAt: nonEmptyStringSchema,
});

const commonRealtimeEventSchemas = [
  z.object({ type: z.literal(REALTIME_EVENT_TYPES.APPROVAL_CHANGED), payload: z.strictObject({}) }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.CONNECTED),
    payload: realtimeConnectedPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.NOTICE_PUBLISHED),
    payload: noticePublishedPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.NOTICE_REVOKED),
    payload: noticeRevokedPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.NOTIFICATION_CREATED),
    payload: notificationCreatedPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.NOTIFICATION_READ),
    payload: notificationReadPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.EXPORT_COMPLETED),
    payload: exportCompletedPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.IMPORT_PROGRESS),
    payload: importProgressPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.IMPORT_COMPLETED),
    payload: importCompletedPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.SERVER_SHUTDOWN),
    payload: serverShutdownPayloadSchema,
  }),
] as const;

export const realtimeEventSchema = z.discriminatedUnion("type", [
  ...commonRealtimeEventSchemas,
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.SESSION_REVOKED),
    payload: sessionRevokedPayloadSchema,
  }),
]);

const realtimeEnvelopeSchema = z.discriminatedUnion("type", [
  ...commonRealtimeEventSchemas,
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.SESSION_REVOKED),
    payload: sessionRevocationEnvelopePayloadSchema,
  }),
]);

export type RealtimeConnectedPayload = z.infer<typeof realtimeConnectedPayloadSchema>;
export type SessionRevokedPayload = z.infer<typeof sessionRevokedPayloadSchema>;
export type NoticePublishedPayload = z.infer<typeof noticePublishedPayloadSchema>;
export type NoticeRevokedPayload = z.infer<typeof noticeRevokedPayloadSchema>;
export type NotificationCreatedPayload = z.infer<typeof notificationCreatedPayloadSchema>;
export type NotificationReadPayload = z.infer<typeof notificationReadPayloadSchema>;
export type ExportCompletedPayload = z.infer<typeof exportCompletedPayloadSchema>;
export type ImportProgressPayload = z.infer<typeof importProgressPayloadSchema>;
export type ImportCompletedPayload = z.infer<typeof importCompletedPayloadSchema>;
export type ServerShutdownPayload = z.infer<typeof serverShutdownPayloadSchema>;
export type RealtimeEvent = z.infer<typeof realtimeEventSchema>;
export type RealtimeEnvelope = z.infer<typeof realtimeEnvelopeSchema>;
export type SessionRevocationCopy = z.infer<typeof sessionRevocationCopySchema>;

export function formatSessionRevocationMessage(
  copy: SessionRevocationCopy,
  translate: (key: SessionRevocationCopy["messageKey"], params?: { reason: string }) => string,
): string {
  return copy.messageKey === "sessionRevocation.bannedWithReason"
    ? translate(copy.messageKey, copy.messageParams)
    : translate(copy.messageKey);
}

/**
 * Validates and constructs a typed `RealtimeEvent` from a raw event type and decoded payload object.
 */
export function validateRealtimeEvent(eventType: string, payload: unknown): RealtimeEvent | null {
  const result = realtimeEventSchema.safeParse({ type: eventType, payload });
  return result.success ? result.data : null;
}

/**
 * Safely parses a serialized SSE frame `(eventType, rawJson)` into a strongly-typed `RealtimeEvent`.
 * Returns `null` on invalid JSON, unknown event types, or malformed payloads.
 */
export function parseRealtimeEvent(eventType: string, rawData: string): RealtimeEvent | null {
  try {
    const parsed: unknown = JSON.parse(rawData);
    return validateRealtimeEvent(eventType, parsed);
  } catch {
    return null;
  }
}

/**
 * Parses a JSON envelope (`{ type, payload }`) exchanged across Redis Pub/Sub replicas.
 */
export function parseRealtimeEnvelope(rawJson: string): RealtimeEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    const result = realtimeEnvelopeSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
