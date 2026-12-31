import type { ApiComponents } from "@tenson/api-client";
import { validationMessage } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tenson/ui/components/card";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { Switch } from "@tenson/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tenson/ui/components/table";
import { cn } from "@tenson/ui/lib/utils";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api/api-action";
import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { changedFields, useAdminForm } from "../form/admin-form";
import { useGroupLabel } from "../notifications/notification-inbox";
import { notificationPanelClass } from "../notifications/notification-reader";

type Preferences = ApiComponents["schemas"]["NotificationPreferences"];
type Props = { readOnly: boolean; openRegionalPreferences: () => void };
const time = z.iso.time({ precision: -1, error: validationMessage("validation.quietHoursTime") });
const timeValidators = { onBlur: time, onSubmit: time };

function switches(channels: Pick<Preferences["channels"][number], "key" | "enabled">[]) {
  return Object.fromEntries(channels.map(({ key, enabled }) => [key, enabled]));
}

function changedSwitches(before: Record<string, boolean>, after: Record<string, boolean>) {
  return Object.fromEntries(Object.entries(after).filter(([key, value]) => before[key] !== value));
}

function NotificationPreferencesForm({
  data,
  readOnly,
  openRegionalPreferences,
}: Props & { data: Preferences }) {
  const t = useTranslations("account.notifications");
  const groupLabel = useGroupLabel();
  const action = useApiAction();
  const disabled = readOnly || action.pending;
  const { channels, groups, quietHoursEnabled, quietHoursStart, quietHoursEnd } = data;
  const initial = {
    channelOverrides: switches(channels),
    topicOverrides: Object.fromEntries(
      groups.flatMap(({ topics }) =>
        topics.map((topic) => [topic.key, switches(topic.channels)] as const),
      ),
    ),
    quietHoursEnabled,
    quietHoursStart,
    quietHoursEnd,
  };
  const form = useAdminForm({
    defaultValues: initial,
    onSubmit: async ({ value, formApi }) => {
      // 只提交改过的开关，避免把主题默认值固化为个人覆盖。
      const { channelOverrides, topicOverrides, ...hours } = changedFields(initial, value);
      const body = {
        ...hours,
        channelOverrides:
          channelOverrides && changedSwitches(initial.channelOverrides, channelOverrides),
        topicOverrides:
          topicOverrides &&
          Object.fromEntries(
            Object.entries(topicOverrides)
              .map(
                ([key, row]) => [key, changedSwitches(initial.topicOverrides[key]!, row)] as const,
              )
              .filter(([, changed]) => Object.keys(changed).length),
          ),
      };
      await action.run((api) => api.PATCH("/api/me/notification-preferences", { body }), {
        fallbackError: t("saveFailed"),
        successMessage: t("saved"),
        invalidateKeys: INVALIDATE_SCOPES.notificationPreferences,
        onSuccess: () => formApi.reset(value),
      });
    },
  });

  return (
    <form.AppForm>
      <form.Form
        className={cn(
          notificationPanelClass,
          "space-y-5 [&_[role=switch][data-unchecked]]:border-muted-foreground [&_input]:border-muted-foreground",
        )}
        blocked={disabled}
        protectUnsaved
      >
        <Card>
          <CardHeader>
            <CardTitle>{t("channels")}</CardTitle>
            <CardDescription>{t("description")}</CardDescription>
          </CardHeader>
          <CardContent>
            <Table aria-label={t("channels")}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("topic")}</TableHead>
                  {channels.map((channel) => (
                    <TableHead
                      key={channel.key}
                      className="w-16 text-center whitespace-normal sm:w-24"
                    >
                      {channel.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell className="font-medium whitespace-normal">{t("master")}</TableCell>
                  <form.Field name="channelOverrides">
                    {(field) =>
                      channels.map(({ key, label }) => (
                        <TableCell key={key} className="text-center">
                          <Switch
                            aria-label={t("masterChannel", { channel: label })}
                            checked={field.state.value[key]}
                            disabled={disabled}
                            onCheckedChange={(next) =>
                              field.handleChange({ ...field.state.value, [key]: next })
                            }
                          />
                        </TableCell>
                      ))
                    }
                  </form.Field>
                </TableRow>
              </TableBody>
              {groups.map((group) => (
                <TableBody key={group.key}>
                  <TableRow className="bg-muted/50">
                    <TableHead colSpan={channels.length + 1} scope="rowgroup">
                      {groupLabel(group.key)}
                    </TableHead>
                  </TableRow>
                  {group.topics.map((topic) => (
                    <TableRow key={topic.key}>
                      <TableCell className="min-w-32 whitespace-normal">
                        <p className="font-medium">{topic.label}</p>
                        <p className="mt-1 text-xs text-muted-foreground">{topic.description}</p>
                        {topic.mandatory && (
                          <p className="mt-1 text-xs font-medium">{t("locked")}</p>
                        )}
                      </TableCell>
                      <form.Subscribe selector={(state) => state.values.channelOverrides}>
                        {(masters) => (
                          <form.Field name="topicOverrides">
                            {(field) =>
                              channels.map(({ key, label }) => {
                                const row = field.state.value[topic.key]!;
                                const paused = !topic.mandatory && !masters[key];
                                return (
                                  <TableCell key={key} className="text-center">
                                    <Switch
                                      aria-label={t("topicChannel", {
                                        topic: topic.label,
                                        channel: label,
                                      })}
                                      checked={!paused && row[key]}
                                      disabled={disabled || topic.mandatory || paused}
                                      onCheckedChange={(next) =>
                                        field.handleChange({
                                          ...field.state.value,
                                          [topic.key]: { ...row, [key]: next },
                                        })
                                      }
                                    />
                                  </TableCell>
                                );
                              })
                            }
                          </form.Field>
                        )}
                      </form.Subscribe>
                    </TableRow>
                  ))}
                </TableBody>
              ))}
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="space-y-4">
            <form.AppField
              name="quietHoursEnabled"
              listeners={{
                onChange: ({ value, fieldApi }) => {
                  // 关闭静音时保留已保存的时段，避免隐藏的未填时间阻止其他设置保存。
                  if (!value) {
                    fieldApi.form.resetField("quietHoursStart");
                    fieldApi.form.resetField("quietHoursEnd");
                  }
                },
              }}
            >
              {(field) => (
                <field.Switch
                  label={t("quiet")}
                  description={t("quietDescription")}
                  disabled={disabled}
                />
              )}
            </form.AppField>
            <form.Subscribe selector={(state) => state.values.quietHoursEnabled}>
              {(enabled) =>
                enabled && (
                  <div className="grid grid-cols-2 gap-4">
                    <form.AppField name="quietHoursStart" validators={timeValidators}>
                      {(field) => (
                        <field.Text type="time" label={t("start")} required disabled={disabled} />
                      )}
                    </form.AppField>
                    <form.AppField name="quietHoursEnd" validators={timeValidators}>
                      {(field) => (
                        <field.Text type="time" label={t("end")} required disabled={disabled} />
                      )}
                    </form.AppField>
                  </div>
                )
              }
            </form.Subscribe>
            <div className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
              {t(data.usesDefaultTimezone ? "defaultTimezone" : "timezone", {
                timezone: data.timezone,
              })}
              {data.usesDefaultTimezone && !readOnly && (
                <Button
                  className="h-auto p-0"
                  size="sm"
                  type="button"
                  variant="link"
                  onClick={openRegionalPreferences}
                >
                  {t("regional")}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
        {!readOnly && (
          <form.Subscribe selector={(state) => state.isDefaultValue}>
            {(unchanged) => (
              <div className="flex justify-end">
                <Button disabled={disabled || unchanged} type="submit">
                  {t("save")}
                </Button>
              </div>
            )}
          </form.Subscribe>
        )}
      </form.Form>
    </form.AppForm>
  );
}

export function NotificationPreferencesPanel(props: Props) {
  const t = useTranslations("account.notifications");
  const query = $api.useQuery("get", "/api/me/notification-preferences");
  if (query.isError)
    return <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />;
  if (query.isPending) return <Skeleton className="h-48 w-full" />;
  return <NotificationPreferencesForm data={query.data} {...props} />;
}
