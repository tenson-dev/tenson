import { Button } from "@tenson/ui/components/button";
import { FieldTitle } from "@tenson/ui/components/field";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
  SelectItem,
} from "@tenson/ui/components/select";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";

import type { AdminMessages } from "../../i18n/messages";
import { useApiAction } from "../../lib/api/api-action";
import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { NotificationList } from "./notification-reader";

export function useGroupLabel() {
  const t = useTranslations("notification.groups");
  return (group: string) => {
    const key = group as keyof AdminMessages["notification"]["groups"];
    return t.has(key) ? t(key) : group;
  };
}

export function MarkAllRead({ group, disabled }: { group?: string; disabled: boolean }) {
  const t = useTranslations("notification");
  const groupLabel = useGroupLabel();
  const status = useTranslations("notice");
  const action = useApiAction();
  return (
    <Button
      variant="outline"
      size="sm"
      type="button"
      disabled={disabled || action.pending}
      onClick={() =>
        void action.run(
          (api) => api.POST("/api/notifications/read-all", { params: { query: { group } } }),
          {
            fallbackError: status("readFailed"),
            successMessage: status("markedRead"),
            invalidateKeys: INVALIDATE_SCOPES.notifications,
          },
        )
      }
    >
      {group ? t("markGroup", { group: groupLabel(group) }) : t("markAll")}
    </Button>
  );
}

export function NotificationInbox({
  onNavigate,
  availableGroups,
  readOnly,
}: {
  onNavigate: () => void;
  availableGroups: string[];
  readOnly: boolean;
}) {
  const t = useTranslations("notification");
  const status = useTranslations("notice");
  const groupLabel = useGroupLabel();
  const [group, setGroup] = useState<string>();
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const readLabel = useId();
  const unread = filter === "unread";
  const inbox = $api.useQuery("get", "/api/notifications", {
    params: { query: { page: 1, pageSize: 10, group, unreadOnly: unread ? "true" : undefined } },
  });
  const groups = [
    { value: "", label: t("allGroups") },
    ...availableGroups.map((value) => ({ value, label: groupLabel(value) })),
  ];
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 py-2">
        <FieldTitle id={readLabel} className="sr-only">
          {t("readStatus")}
        </FieldTitle>
        <SegmentedControl<"all" | "unread">
          size="sm"
          aria-labelledby={readLabel}
          value={filter}
          onValueChange={(next) => {
            if (next) setFilter(next);
          }}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="all">{t("all")}</SegmentedControlItem>
          <SegmentedControlItem value="unread">{status("unread")}</SegmentedControlItem>
        </SegmentedControl>
        <Select
          items={groups}
          value={group ?? ""}
          onValueChange={(next) => setGroup(next || undefined)}
        >
          <SelectTrigger size="sm" aria-label={t("group")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {groups.map(({ value, label }) => (
              <SelectItem
                key={value}
                value={value}
                className="focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-inset"
              >
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!readOnly && <MarkAllRead group={group} disabled={!inbox.data?.unreadCount} />}
      </div>
      {inbox.isError ? (
        <QueryErrorAlert message={t("loadFailed")} onRetry={() => void inbox.refetch()} />
      ) : inbox.isPending ? (
        <Skeleton className="h-16" />
      ) : !inbox.data.items.length ? (
        <p className="p-6 text-center text-muted-foreground">
          {unread ? t("emptyUnread") : t("empty")}
        </p>
      ) : (
        <NotificationList readOnly={readOnly} items={inbox.data.items} onNavigate={onNavigate} />
      )}
    </>
  );
}
