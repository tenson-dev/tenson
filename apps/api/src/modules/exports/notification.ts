import { createApiTranslator } from "../../lib/http/i18n";
import { exportCompleted, exportFailed } from "../domain-events/core";
import { defineNotification, defineNotificationTopic } from "../notifications/registry";

export const exportTopic = defineNotificationTopic({
  key: "task.export",
  group: "task",
  defaultChannels: ["in_app", "email"],
  labelKey: "exportResult.title",
  descriptionKey: "exportResult.description",
});

export const exportNotifications = [exportCompleted, exportFailed].map((event) => {
  const completed = event.type === exportCompleted.type;
  return defineNotification({
    event,
    topicKey: exportTopic.key,
    severity: completed ? "info" : "error",
    recipients: ({ createdBy }) => [createdBy],
    render({ fileName, occurredAt }, { locale }) {
      const t = createApiTranslator(locale);
      return {
        title: t(completed ? "exportResult.completedTitle" : "exportResult.failedTitle", {
          fileName,
        }),
        body: t(completed ? "exportResult.completedBody" : "exportResult.failedBody"),
        occurredAt,
        actionUrl: "/#exports",
      };
    },
  });
});
