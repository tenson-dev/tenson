import { redactSensitiveText } from "@workspace/shared";
import nodemailer from "nodemailer";
import { Resend } from "resend";

import type { ApiEnv } from "../env";

export type MailProviderKind = "none" | "resend" | "smtp";
export type EffectiveMailProvider = "resend" | "smtp" | "log";

export interface MailMessage {
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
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
  sendMail: (message: MailMessage) => Promise<MailSendResult>;
}

export interface MailNotificationConfig {
  readonly provider: MailProviderKind;
  readonly from: string;
  readonly resendApiKey?: string;
  readonly smtp?: {
    readonly host: string;
    readonly port: number;
    readonly secure: boolean;
    readonly user?: string;
    readonly pass?: string;
  };
}

export type StructuredMailLogger = (entry: Record<string, unknown>) => void;

interface ResendClientLike {
  emails: {
    send: (payload: {
      from: string;
      to: string[];
      subject: string;
      text: string;
      html?: string;
    }) => Promise<{ data: { id: string } | null; error: { message: string } | null }>;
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
  readonly logger?: StructuredMailLogger;
  readonly createResendClient?: (apiKey: string) => ResendClientLike;
  readonly createSmtpTransport?: (
    config: NonNullable<MailNotificationConfig["smtp"]>,
  ) => SmtpTransportLike;
}

const SIMPLE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseEmailRecipients(raw: string): string[] {
  return raw
    .split(/[,;]+/)
    .map((entry) => entry.trim())
    .filter((entry) => SIMPLE_EMAIL_PATTERN.test(entry));
}

function defaultMailLogger(entry: Record<string, unknown>): void {
  console.error("[mail:notification]", JSON.stringify(entry));
}

function createDegradedLoggerAdapter(
  reason: string,
  logger: StructuredMailLogger,
): MailNotificationAdapter {
  return {
    provider: "log",
    degraded: true,
    degradedReason: reason,
    async sendMail(message: MailMessage): Promise<MailSendResult> {
      logger({
        level: "warn",
        event: "mail.degraded",
        reason,
        to: [...message.to],
        subject: redactSensitiveText(message.subject),
        text: redactSensitiveText(message.text),
      });
      return {
        delivered: false,
        provider: "log",
        degraded: true,
        reason,
      };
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
    return {
      provider: "resend",
      degraded: false,
      async sendMail(message: MailMessage): Promise<MailSendResult> {
        if (message.to.length === 0) {
          const reason = "未配置有效告警收件人，已降级为结构化日志";
          logger({
            level: "warn",
            event: "mail.no_recipients",
            provider: "resend",
            reason,
            subject: redactSensitiveText(message.subject),
          });
          return { delivered: false, provider: "log", degraded: true, reason };
        }

        try {
          const response = await client.emails.send({
            from,
            to: [...message.to],
            subject: message.subject,
            text: message.text,
            ...(message.html ? { html: message.html } : {}),
          });
          if (response.error) {
            const safeReason = redactSensitiveText(response.error.message);
            logger({
              level: "error",
              event: "mail.send_failed",
              provider: "resend",
              reason: safeReason,
              to: [...message.to],
              subject: redactSensitiveText(message.subject),
            });
            return { delivered: false, provider: "resend", degraded: false, reason: safeReason };
          }
          return {
            delivered: true,
            provider: "resend",
            degraded: false,
            ...(response.data?.id ? { messageId: response.data.id } : {}),
          };
        } catch (error) {
          const safeReason = redactSensitiveText(
            error instanceof Error ? error.message : String(error),
          );
          logger({
            level: "error",
            event: "mail.send_exception",
            provider: "resend",
            reason: safeReason,
            to: [...message.to],
            subject: redactSensitiveText(message.subject),
          });
          return { delivered: false, provider: "resend", degraded: false, reason: safeReason };
        }
      },
    };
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
    ? deps.createSmtpTransport(smtp)
    : nodemailer.createTransport({
        host: smtpHost,
        port: smtp.port,
        secure: smtp.secure,
        ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass ?? "" } } : {}),
      });

  return {
    provider: "smtp",
    degraded: false,
    async sendMail(message: MailMessage): Promise<MailSendResult> {
      if (message.to.length === 0) {
        const reason = "未配置有效告警收件人，已降级为结构化日志";
        logger({
          level: "warn",
          event: "mail.no_recipients",
          provider: "smtp",
          reason,
          subject: redactSensitiveText(message.subject),
        });
        return { delivered: false, provider: "log", degraded: true, reason };
      }

      try {
        const info = await transport.sendMail({
          from,
          to: message.to.join(", "),
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
        });
        return {
          delivered: true,
          provider: "smtp",
          degraded: false,
          ...(info.messageId ? { messageId: info.messageId } : {}),
        };
      } catch (error) {
        const safeReason = redactSensitiveText(
          error instanceof Error ? error.message : String(error),
        );
        logger({
          level: "error",
          event: "mail.send_exception",
          provider: "smtp",
          reason: safeReason,
          to: [...message.to],
          subject: redactSensitiveText(message.subject),
        });
        return { delivered: false, provider: "smtp", degraded: false, reason: safeReason };
      }
    },
  };
}

export function createMailNotificationAdapterFromEnv(
  env: Pick<
    ApiEnv,
    | "MAIL_PROVIDER"
    | "MAIL_FROM"
    | "RESEND_API_KEY"
    | "SMTP_HOST"
    | "SMTP_PORT"
    | "SMTP_SECURE"
    | "SMTP_USER"
    | "SMTP_PASS"
  >,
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
