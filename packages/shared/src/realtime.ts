import { NOTICE_TYPE_VALUES, type NoticeType } from "./system";

export const REALTIME_EVENT_TYPES = {
  CONNECTED: "connected",
  SESSION_REVOKED: "session.revoked",
  NOTICE_PUBLISHED: "notice.published",
  EXPORT_COMPLETED: "export.completed",
} as const;

export type RealtimeEventType = (typeof REALTIME_EVENT_TYPES)[keyof typeof REALTIME_EVENT_TYPES];

export const REALTIME_EVENT_TYPE_VALUES = [
  REALTIME_EVENT_TYPES.CONNECTED,
  REALTIME_EVENT_TYPES.SESSION_REVOKED,
  REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
  REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
] as const;

export const SESSION_REVOKE_REASONS = {
  SESSION_REVOKED: "session_revoked",
  ALL_SESSIONS_REVOKED: "all_sessions_revoked",
  USER_BANNED: "user_banned",
  USER_DELETED: "user_deleted",
} as const;

export type SessionRevokeReason =
  (typeof SESSION_REVOKE_REASONS)[keyof typeof SESSION_REVOKE_REASONS];

const VALID_REVOKE_REASONS = new Set<string>(Object.values(SESSION_REVOKE_REASONS));
const VALID_NOTICE_TYPES = new Set<string>(NOTICE_TYPE_VALUES);

export interface RealtimeConnectedPayload {
  sessionId: string;
  userId: string;
  connectedAt: string;
}

export interface SessionRevokedPayload {
  reason: SessionRevokeReason;
  message: string;
  sessionId?: string | null;
  userId?: string | null;
  revokedAt: string;
}

export interface NoticePublishedPayload {
  noticeId: number;
  title: string;
  noticeType: NoticeType;
  publishedAt: string;
}

export interface ExportCompletedPayload {
  jobId: string;
  fileName: string;
  downloadUrl: string;
  completedAt: string;
}

export type RealtimeEvent =
  | { type: typeof REALTIME_EVENT_TYPES.CONNECTED; payload: RealtimeConnectedPayload }
  | { type: typeof REALTIME_EVENT_TYPES.SESSION_REVOKED; payload: SessionRevokedPayload }
  | { type: typeof REALTIME_EVENT_TYPES.NOTICE_PUBLISHED; payload: NoticePublishedPayload }
  | { type: typeof REALTIME_EVENT_TYPES.EXPORT_COMPLETED; payload: ExportCompletedPayload };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isOptionalNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

function isSafeDownloadUrl(value: unknown): value is string {
  if (!isNonEmptyString(value)) return false;
  const trimmed = value.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Validates and constructs a typed `RealtimeEvent` from a raw event type and decoded payload object.
 */
export function validateRealtimeEvent(eventType: string, payload: unknown): RealtimeEvent | null {
  if (!isRecord(payload)) return null;

  switch (eventType) {
    case REALTIME_EVENT_TYPES.CONNECTED: {
      if (
        isNonEmptyString(payload.sessionId) &&
        isNonEmptyString(payload.userId) &&
        isNonEmptyString(payload.connectedAt)
      ) {
        return {
          type: REALTIME_EVENT_TYPES.CONNECTED,
          payload: {
            sessionId: payload.sessionId,
            userId: payload.userId,
            connectedAt: payload.connectedAt,
          },
        };
      }
      return null;
    }

    case REALTIME_EVENT_TYPES.SESSION_REVOKED: {
      if (
        typeof payload.reason === "string" &&
        VALID_REVOKE_REASONS.has(payload.reason) &&
        isNonEmptyString(payload.message) &&
        isNonEmptyString(payload.revokedAt) &&
        isOptionalNullableString(payload.sessionId) &&
        isOptionalNullableString(payload.userId)
      ) {
        return {
          type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
          payload: {
            reason: payload.reason as SessionRevokeReason,
            message: payload.message,
            revokedAt: payload.revokedAt,
            ...(payload.sessionId !== undefined ? { sessionId: payload.sessionId } : {}),
            ...(payload.userId !== undefined ? { userId: payload.userId } : {}),
          },
        };
      }
      return null;
    }

    case REALTIME_EVENT_TYPES.NOTICE_PUBLISHED: {
      if (
        typeof payload.noticeId === "number" &&
        Number.isInteger(payload.noticeId) &&
        payload.noticeId > 0 &&
        isNonEmptyString(payload.title) &&
        typeof payload.noticeType === "string" &&
        VALID_NOTICE_TYPES.has(payload.noticeType) &&
        isNonEmptyString(payload.publishedAt)
      ) {
        return {
          type: REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
          payload: {
            noticeId: payload.noticeId,
            title: payload.title,
            noticeType: payload.noticeType as NoticeType,
            publishedAt: payload.publishedAt,
          },
        };
      }
      return null;
    }

    case REALTIME_EVENT_TYPES.EXPORT_COMPLETED: {
      if (
        isNonEmptyString(payload.jobId) &&
        isNonEmptyString(payload.fileName) &&
        isSafeDownloadUrl(payload.downloadUrl) &&
        isNonEmptyString(payload.completedAt)
      ) {
        return {
          type: REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
          payload: {
            jobId: payload.jobId,
            fileName: payload.fileName,
            downloadUrl: payload.downloadUrl.trim(),
            completedAt: payload.completedAt,
          },
        };
      }
      return null;
    }

    default:
      return null;
  }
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
    if (!isRecord(parsed) || typeof parsed.type !== "string") {
      return null;
    }
    return validateRealtimeEvent(parsed.type, parsed.payload);
  } catch {
    return null;
  }
}
