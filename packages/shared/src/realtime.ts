import { z } from "zod";

import { NOTICE_TYPE_VALUES } from "./system";

export const REALTIME_EVENT_TYPES = {
  CONNECTED: "connected",
  SESSION_REVOKED: "session.revoked",
  NOTICE_PUBLISHED: "notice.published",
  EXPORT_COMPLETED: "export.completed",
  SERVER_SHUTDOWN: "server.shutdown",
} as const;

export type RealtimeEventType = (typeof REALTIME_EVENT_TYPES)[keyof typeof REALTIME_EVENT_TYPES];

export const REALTIME_EVENT_TYPE_VALUES = [
  REALTIME_EVENT_TYPES.CONNECTED,
  REALTIME_EVENT_TYPES.SESSION_REVOKED,
  REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
  REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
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

export const sessionRevokedPayloadSchema = z.object({
  reason: z.enum(SESSION_REVOKE_REASON_VALUES),
  message: nonEmptyStringSchema,
  sessionId: z.string().nullable().optional(),
  userId: z.string().nullable().optional(),
  revokedAt: nonEmptyStringSchema,
});

export const noticePublishedPayloadSchema = z.object({
  noticeId: z.number().int().positive(),
  title: nonEmptyStringSchema,
  noticeType: z.enum(NOTICE_TYPE_VALUES),
  publishedAt: nonEmptyStringSchema,
});

export const exportCompletedPayloadSchema = z.object({
  jobId: nonEmptyStringSchema,
  fileName: nonEmptyStringSchema,
  downloadUrl: safeDownloadUrlSchema,
  completedAt: nonEmptyStringSchema,
});

export const serverShutdownPayloadSchema = z.object({
  reason: nonEmptyStringSchema,
  retryAfterMs: z.number().int().min(0).optional(),
  shuttingDownAt: nonEmptyStringSchema,
});

export const realtimeEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.CONNECTED),
    payload: realtimeConnectedPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.SESSION_REVOKED),
    payload: sessionRevokedPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.NOTICE_PUBLISHED),
    payload: noticePublishedPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.EXPORT_COMPLETED),
    payload: exportCompletedPayloadSchema,
  }),
  z.object({
    type: z.literal(REALTIME_EVENT_TYPES.SERVER_SHUTDOWN),
    payload: serverShutdownPayloadSchema,
  }),
]);

export type RealtimeConnectedPayload = z.infer<typeof realtimeConnectedPayloadSchema>;
export type SessionRevokedPayload = z.infer<typeof sessionRevokedPayloadSchema>;
export type NoticePublishedPayload = z.infer<typeof noticePublishedPayloadSchema>;
export type ExportCompletedPayload = z.infer<typeof exportCompletedPayloadSchema>;
export type ServerShutdownPayload = z.infer<typeof serverShutdownPayloadSchema>;
export type RealtimeEvent = z.infer<typeof realtimeEventSchema>;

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
export function parseRealtimeEnvelope(rawJson: string): RealtimeEvent | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    const result = realtimeEventSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
