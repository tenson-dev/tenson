import { REDACTED_VALUE, redactSensitiveText } from "@tenson/shared";
import nodemailer from "nodemailer";
import { Resend } from "resend";
import { z } from "zod";

import type { MailEnv } from "../../env";
import { withTimeout } from "../async-utils";
import { logger } from "./observability";

export type MailProviderKind = "none" | "resend" | "smtp";
export type EffectiveMailProvider = "resend" | "smtp" | "log";

export const DEFAULT_MAIL_SEND_TIMEOUT_MS = 10_000;

export interface MailMessage {
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
  /** Do not write the message body to structured logs, including when no transport is configured. */
  readonly sensitiveContent?: boolean;
  /** Optional structured domain context attached to degraded or error log records. */
  readonly context?: Record<string, unknown>;
}

export interface MailSendResult {
  readonly delivered: boolean;
  readonly provider: EffectiveMailProvider;
  readonly degraded: boolean;
  readonly reason?: string;
  readonly messageId?: string;
}

export interface MailNotificationAdapter {
  readonly provider: EffectiveMailProvider;
  readonly degraded: boolean;
  readonly degradedReason?: string;
  /** Non-throwing delivery seam: always returns a `MailSendResult` and isolates transport failures. */
  sendMail: (message: MailMessage, signal?: AbortSignal) => Promise<MailSendResult>;
}

export interface MailNotificationConfig {
  readonly provider: MailProviderKind;
  readonly from: string;
  readonly resendApiKey?: string;
  readonly timeoutMs?: number;
  readonly smtp?: {
    readonly host: string;
    readonly port: number;
    readonly secure: boolean;
    readonly user?: string;
    readonly pass?: string;
  };
}

export interface StructuredNotificationLogEntry {
  readonly level: "warn" | "error";
  readonly event: string;
  readonly reason?: string;
  readonly provider?: EffectiveMailProvider;
  readonly to?: readonly string[];
  readonly subject?: string;
  readonly text?: string;
  readonly [key: string]: unknown;
}

export type StructuredNotificationLogger = (entry: StructuredNotificationLogEntry) => void;

interface ResendClientLike {
  emails: {
    send: (
      payload: {
        from: string;
        to: string[];
        subject: string;
        text: string;
        html?: string;
      },
      requestOptions?: { signal?: AbortSignal },
    ) => Promise<{ data: { id: string } | null; error: { message: string } | null }>;
  };
}

interface SmtpTransportLike {
  sendMail: (payload: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html?: string;
  }) => Promise<{ messageId?: string }>;
}

export interface CreateMailAdapterDeps {
  readonly logger?: StructuredNotificationLogger;
  readonly createResendClient?: (apiKey: string) => ResendClientLike;
  readonly createSmtpTransport?: (
    config: NonNullable<MailNotificationConfig["smtp"]>,
    timeoutMs: number,
  ) => SmtpTransportLike;
}

const emailRecipientSchema = z.email();

export function parseEmailRecipients(raw: string): string[] {
  return raw
    .split(/[,;]+/)
    .map((entry) => entry.trim())
    .filter((entry) => emailRecipientSchema.safeParse(entry).success);
}

export function maskMailAddress(address: string): string {
  return `${address[0]}***${address.slice(address.lastIndexOf("@"))}`;
}

function redactMailText(text: string): string {
  return redactSensitiveText(text).replace(
    /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+/gi,
    maskMailAddress,
  );
}

function defaultMailLogger(entry: StructuredNotificationLogEntry): void {
  const { level, ...fields } = entry;
  if (level === "warn") {
    logger.warn({ scope: "mail:notification", ...fields }, "[mail:notification]");
  } else {
    logger.error({ scope: "mail:notification", ...fields }, "[mail:notification]");
  }
}

function emitDegradedMailLog(params: {
  logger: StructuredNotificationLogger;
  event: "mail.degraded" | "mail.no_recipients";
  provider: EffectiveMailProvider;
  reason: string;
  message: MailMessage;
}): MailSendResult {
  const { logger, event, provider, reason, message } = params;
  logger({
    ...message.context,
    level: "warn",
    event,
    provider,
    reason,
    to: message.to.map(maskMailAddress),
    subject: message.sensitiveContent ? REDACTED_VALUE : redactMailText(message.subject),
    text: message.sensitiveContent ? REDACTED_VALUE : redactMailText(message.text),
  });
  return {
    delivered: false,
    provider: "log",
    degraded: true,
    reason,
  };
}

function createDegradedLoggerAdapter(
  reason: string,
  logger: StructuredNotificationLogger,
): MailNotificationAdapter {
  return {
    provider: "log",
    degraded: true,
    degradedReason: reason,
    async sendMail(message: MailMessage): Promise<MailSendResult> {
      return emitDegradedMailLog({
        logger,
        event: message.to.length === 0 ? "mail.no_recipients" : "mail.degraded",
        provider: "log",
        reason: message.to.length === 0 ? "未配置有效收件人，已自动降级为结构化告警日志" : reason,
        message,
      });
    },
  };
}

function createTransportMailAdapter(params: {
  readonly provider: "resend" | "smtp";
  readonly timeoutMs: number;
  readonly logger: StructuredNotificationLogger;
  readonly dispatch: (
    message: MailMessage,
    signal: AbortSignal,
  ) => Promise<{ ok: true; messageId?: string } | { ok: false; reason: string }>;
}): MailNotificationAdapter {
  const { provider, timeoutMs, logger, dispatch } = params;

  return {
    provider,
    degraded: false,
    async sendMail(message: MailMessage, parentSignal?: AbortSignal): Promise<MailSendResult> {
      if (message.to.length === 0) {
        return emitDegradedMailLog({
          logger,
          event: "mail.no_recipients",
          provider,
          reason: "未配置有效收件人，已自动降级为结构化告警日志",
          message,
        });
      }

      try {
        const outcome = await withTimeout(
          timeoutMs,
          (signal) =>
            dispatch(message, parentSignal ? AbortSignal.any([signal, parentSignal]) : signal),
          (ms) => new Error(`邮件发送超时（超过 ${ms} ms）`),
        );
        if (!outcome.ok) {
          const safeReason = message.sensitiveContent
            ? REDACTED_VALUE
            : redactMailText(outcome.reason);
          logger({
            ...message.context,
            level: "error",
            event: "mail.send_failed",
            provider,
            reason: safeReason,
            to: message.to.map(maskMailAddress),
            subject: message.sensitiveContent ? REDACTED_VALUE : redactMailText(message.subject),
          });
          return { delivered: false, provider, degraded: false, reason: safeReason };
        }
        return {
          delivered: true,
          provider,
          degraded: false,
          ...(outcome.messageId ? { messageId: outcome.messageId } : {}),
        };
      } catch (error) {
        const safeReason = message.sensitiveContent
          ? REDACTED_VALUE
          : redactMailText(error instanceof Error ? error.message : String(error));
        logger({
          ...message.context,
          level: "error",
          event: "mail.send_exception",
          provider,
          reason: safeReason,
          to: message.to.map(maskMailAddress),
          subject: message.sensitiveContent ? REDACTED_VALUE : redactMailText(message.subject),
        });
        return { delivered: false, provider, degraded: false, reason: safeReason };
      }
    },
  };
}

/**
 * Domain-agnostic email notification port supporting Resend, Nodemailer SMTP, and automatic
 * structured-log degradation whenever credentials or sender/recipient settings are absent.
 */
export function createMailNotificationAdapter(
  config: MailNotificationConfig,
  deps: CreateMailAdapterDeps = {},
): MailNotificationAdapter {
  const logger = deps.logger ?? defaultMailLogger;
  const from = config.from.trim();
  const timeoutMs = Math.max(100, config.timeoutMs ?? DEFAULT_MAIL_SEND_TIMEOUT_MS);

  if (config.provider === "none") {
    return createDegradedLoggerAdapter("MAIL_PROVIDER=none（默认降级为结构化日志）", logger);
  }

  if (!from) {
    return createDegradedLoggerAdapter(
      `MAIL_PROVIDER=${config.provider} 未配置发件人 MAIL_FROM，已自动降级为结构化日志`,
      logger,
    );
  }

  if (config.provider === "resend") {
    const apiKey = config.resendApiKey?.trim() ?? "";
    if (!apiKey) {
      return createDegradedLoggerAdapter(
        "MAIL_PROVIDER=resend 缺少 RESEND_API_KEY，已自动降级为结构化日志",
        logger,
      );
    }

    const client = deps.createResendClient ? deps.createResendClient(apiKey) : new Resend(apiKey);
    return createTransportMailAdapter({
      provider: "resend",
      timeoutMs,
      logger,
      async dispatch(message, signal) {
        const response = await client.emails.send(
          {
            from,
            to: [...message.to],
            subject: message.subject,
            text: message.text,
            ...(message.html ? { html: message.html } : {}),
          },
          { signal },
        );
        if (response.error) {
          return { ok: false, reason: response.error.message };
        }
        return { ok: true, ...(response.data?.id ? { messageId: response.data.id } : {}) };
      },
    });
  }

  const smtp = config.smtp;
  const smtpHost = smtp?.host.trim() ?? "";
  if (!smtp || !smtpHost) {
    return createDegradedLoggerAdapter(
      "MAIL_PROVIDER=smtp 缺少 SMTP_HOST，已自动降级为结构化日志",
      logger,
    );
  }

  const transport = deps.createSmtpTransport
    ? deps.createSmtpTransport(smtp, timeoutMs)
    : nodemailer.createTransport({
        host: smtpHost,
        port: smtp.port,
        secure: smtp.secure,
        connectionTimeout: timeoutMs,
        greetingTimeout: timeoutMs,
        socketTimeout: timeoutMs,
        ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass ?? "" } } : {}),
      });

  return createTransportMailAdapter({
    provider: "smtp",
    timeoutMs,
    logger,
    async dispatch(message) {
      const info = await transport.sendMail({
        from,
        to: message.to.join(", "),
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
      });
      return { ok: true, ...(info.messageId ? { messageId: info.messageId } : {}) };
    },
  });
}

export function createMailNotificationAdapterFromEnv(
  env: MailEnv,
  deps?: CreateMailAdapterDeps,
): MailNotificationAdapter {
  return createMailNotificationAdapter(
    {
      provider: env.MAIL_PROVIDER,
      from: env.MAIL_FROM,
      resendApiKey: env.RESEND_API_KEY,
      smtp: {
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
      },
    },
    deps,
  );
}
