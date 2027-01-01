import type { NotificationSeverity } from "@tenson/shared";
import type { RegionalPreferences } from "@tenson/shared/i18n";

import { createApiFormatter, createApiTranslator } from "../../lib/http/i18n";
import type { NotificationMessage } from "./registry";

const severityColors = {
  info: "#2563eb",
  warning: "#b45309",
  error: "#dc2626",
  critical: "#991b1b",
};

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function assertNotificationAction(actionUrl: string) {
  const origin = "https://tenson.invalid";
  const target = URL.parse(actionUrl, origin);
  if (
    !actionUrl.startsWith("/") ||
    actionUrl.startsWith("//") ||
    /[\\\p{Cc}]/u.test(actionUrl) ||
    target?.origin !== origin ||
    target.pathname.startsWith("//")
  ) {
    throw new Error("Invalid notification action URL");
  }
}

function notificationBody(input: RenderInput) {
  const { body, occurredAt, timezone } = input;
  if (!occurredAt) return body;
  const time = createApiFormatter(input).dateTime(occurredAt, {
    dateStyle: "medium",
    timeStyle: "medium",
  });
  return `${body}\n${time} (${timezone})`;
}

type RenderInput = NotificationMessage &
  RegionalPreferences & {
    siteName: string;
    appUrl?: string;
    severity: NotificationSeverity;
  };

export function renderNotification(input: RenderInput) {
  if (input.actionUrl !== undefined) assertNotificationAction(input.actionUrl);
  const message = {
    title: input.title,
    body: notificationBody(input),
    actionUrl: input.actionUrl,
  };
  return { message, email: () => formatEmail(input, message.body) };
}

export function renderNotificationEmail(input: RenderInput) {
  return renderNotification(input).email();
}

export function formatNotificationEmail(input: RenderInput & { renderedBody: string }) {
  return formatEmail(input, input.renderedBody);
}

function formatEmail(input: RenderInput, body: string) {
  const { siteName, appUrl, severity, actionUrl, locale } = input;
  const t = createApiTranslator(locale);
  const level = t(`mail.notification.severity.${severity}`);
  const open = t("mail.notification.open");
  const preferences = t("mail.notification.preferences");
  const preferenceUrl = appUrl && new URL("/account?tab=notifications", appUrl).href;
  const target = appUrl && actionUrl && new URL(actionUrl, appUrl).href;
  const title = input.title.replace(/[\r\n]+/g, " ").trim();
  const subject = (input.emailSubject ?? `[${siteName}] ${title}`).replace(/[\r\n]+/g, " ");
  const text = [
    `${siteName} · ${level}`,
    title,
    body,
    ...(target ? [`${open}: ${target}`] : []),
    ...(preferenceUrl ? [`${preferences}: ${preferenceUrl}`] : []),
  ].join("\n\n");
  const color = severityColors[severity];
  const html = `<!doctype html><html lang="${locale}"><body style="background:#f1f5f9;padding:24px;font:16px/1.5 sans-serif;color:#0f172a">
  <main style="max-width:560px;margin:auto;background:#fff;border-top:5px solid ${color};padding:24px">
    <div>${escapeHtml(siteName)} · <strong style="color:${color}">${escapeHtml(level)}</strong></div>
    <h1 style="font-size:22px">${escapeHtml(title)}</h1>
    <p>${escapeHtml(body).replaceAll("\n", "<br>")}</p>
    ${target ? `<a style="display:inline-block;padding:10px 16px;border-radius:6px;background:#1d4ed8;color:white;text-decoration:none" href="${escapeHtml(target)}">${escapeHtml(open)}</a>` : ""}
    ${preferenceUrl ? `<footer style="margin-top:24px;font-size:13px"><a href="${escapeHtml(preferenceUrl)}">${escapeHtml(preferences)}</a></footer>` : ""}
  </main></body></html>`;
  return { subject, html, text };
}
