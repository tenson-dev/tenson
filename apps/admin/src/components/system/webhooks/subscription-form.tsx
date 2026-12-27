import { REDACTED_VALUE } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Checkbox } from "@tenson/ui/components/checkbox";
import { FieldLabel, FieldTitle } from "@tenson/ui/components/field";
import { Input } from "@tenson/ui/components/input";
import { Label } from "@tenson/ui/components/label";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { Switch } from "@tenson/ui/components/switch";
import { toast } from "@tenson/ui/components/toast";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { FormDialog } from "../../form/form-dialog";
import type { WebhookSubscriptionItem, EventGroups } from "./subscriptions";

function EventCheckbox({
  type,
  label,
  description,
  checked,
  onToggle,
}: {
  type: string;
  label: string;
  description?: string;
  checked: boolean;
  onToggle: (type: string, checked: boolean) => void;
}) {
  const id = `webhook-event-${type}`;
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm" htmlFor={id}>
      <Checkbox
        checked={checked}
        id={id}
        onCheckedChange={(value) => onToggle(type, value === true)}
      />
      <span className="grid gap-0.5 wrap-anywhere">
        {label}
        {description && <span className="text-xs text-muted-foreground">{description}</span>}
      </span>
    </label>
  );
}

export function WebhookSubscriptionModal({
  open,
  onOpenChange,
  target,
  groups,
  registeredTypes,
  onCreatedSecret,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: WebhookSubscriptionItem | null;
  groups: EventGroups;
  registeredTypes: ReadonlySet<string>;
  onCreatedSecret: (secret: string) => void;
}) {
  const t = useTranslations("operations");
  const action = useApiAction();
  const [name, setName] = useState(target?.name ?? "");
  const [url, setUrl] = useState(target?.url ?? "");
  const [selectedEvents, setSelectedEvents] = useState<string[]>(() => {
    if (target) return target.events;
    const first = groups[0]?.events[0];
    return first ? [first.type] : [];
  });
  const [enabled, setEnabled] = useState(target?.enabled ?? true);
  const [timeoutSec, setTimeoutSec] = useState(
    String(Math.max(1, Math.round((target?.timeoutMs ?? 10000) / 1000))),
  );
  const [maxAttempts, setMaxAttempts] = useState(String(target?.maxAttempts ?? 5));

  const unregistered = target?.events.filter((type) => !registeredTypes.has(type)) ?? [];
  // PATCH 只校验提交的事件。未改动订阅范围时保留历史事件，避免修改其他字段时静默移除。
  const eventsChanged =
    !target ||
    selectedEvents.length !== target.events.length ||
    selectedEvents.some((type) => !target.events.includes(type));
  const invalidSelection =
    eventsChanged && selectedEvents.some((type) => !registeredTypes.has(type));

  const toggleEvent = (eventType: string, checked: boolean) => {
    setSelectedEvents((current) =>
      checked
        ? current.includes(eventType)
          ? current
          : [...current, eventType]
        : current.filter((item) => item !== eventType),
    );
  };

  const handleSubmit = async () => {
    if (selectedEvents.length === 0) {
      toast.error(t("webhooksEventsRequired"));
      return;
    }
    const parsedTimeoutSec = Number.parseFloat(timeoutSec);
    const parsedMaxAttempts = Number.parseInt(maxAttempts, 10);
    const body = {
      name: name.trim(),
      url: url.trim(),
      enabled,
      timeoutMs: Number.isFinite(parsedTimeoutSec)
        ? Math.min(30000, Math.max(1000, Math.round(parsedTimeoutSec * 1000)))
        : 10000,
      maxAttempts: Number.isFinite(parsedMaxAttempts) ? parsedMaxAttempts : 5,
    };

    if (target) {
      const ok = await action.run(
        (api) =>
          api.PATCH("/api/webhooks/{id}", {
            params: { path: { id: target.id } },
            body: eventsChanged ? { ...body, events: selectedEvents } : body,
          }),
        {
          fallbackError: t("webhooksUpdateFailed"),
          successMessage: t("webhooksUpdated", { name: body.name }),
          invalidateKeys: INVALIDATE_SCOPES.webhooks,
        },
      );
      if (ok) onOpenChange(false);
      return;
    }

    const ok = await action.run(
      (api) => api.POST("/api/webhooks", { body: { ...body, events: selectedEvents } }),
      {
        fallbackError: t("webhooksCreateFailed"),
        successMessage: t("webhooksCreated", { name: body.name }),
        invalidateKeys: INVALIDATE_SCOPES.webhooks,
        onSuccess: (created) => {
          if (created?.signingSecret && created.signingSecret !== REDACTED_VALUE) {
            onCreatedSecret(created.signingSecret);
          }
        },
      },
    );
    if (ok) onOpenChange(false);
  };

  return (
    <FormDialog
      contentClassName="sm:max-w-lg"
      onOpenChange={onOpenChange}
      onSubmit={handleSubmit}
      open={open}
      pending={action.pending}
      submitDisabled={
        !name.trim() || !url.trim() || selectedEvents.length === 0 || invalidSelection
      }
      submitLabel={target ? t("saveChanges") : t("webhooksCreate")}
      title={target ? t("webhooksEdit") : t("webhooksCreate")}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <FieldLabel htmlFor="webhook-name" required>
            {t("webhooksName")}
          </FieldLabel>
          <Input
            id="webhook-name"
            onChange={(e) => setName(e.target.value)}
            placeholder={t("webhooksNamePlaceholder")}
            value={name}
          />
        </div>
        <div className="space-y-1.5">
          <FieldLabel htmlFor="webhook-url" required>
            {t("webhooksUrl")}
          </FieldLabel>
          <Input
            id="webhook-url"
            onChange={(e) => setUrl(e.target.value)}
            placeholder={t("webhooksUrlPlaceholder")}
            type="url"
            value={url}
          />
        </div>
        <fieldset aria-labelledby="webhook-events-label" className="space-y-2">
          <FieldTitle id="webhook-events-label" required>
            {t("webhooksEvents")}
          </FieldTitle>
          {unregistered.length > 0 && (
            <div className="space-y-1 text-xs">
              <DictBadge variant="warning">{t("webhooksUnregistered")}</DictBadge>
              <p>{t("webhooksUnregisteredHint")}</p>
            </div>
          )}
          <ScrollArea className="max-h-64 rounded-md border">
            <div className="space-y-4 p-3">
              {unregistered.map((type) => (
                <EventCheckbox
                  key={type}
                  type={type}
                  label={type}
                  checked={selectedEvents.includes(type)}
                  onToggle={toggleEvent}
                />
              ))}
              {groups.map(({ group, label: groupLabel, events }) => (
                <fieldset key={group} className="space-y-2">
                  <legend className="text-xs font-semibold text-muted-foreground">
                    {groupLabel}
                  </legend>
                  {events.map(({ type, label, description }) => (
                    <EventCheckbox
                      key={type}
                      type={type}
                      label={label}
                      description={description}
                      checked={selectedEvents.includes(type)}
                      onToggle={toggleEvent}
                    />
                  ))}
                </fieldset>
              ))}
            </div>
          </ScrollArea>
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="webhook-timeout">{t("webhooksTimeoutMs")}</Label>
            <Input
              id="webhook-timeout"
              max={30}
              min={1}
              onChange={(e) => setTimeoutSec(e.target.value)}
              step={1}
              type="number"
              value={timeoutSec}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="webhook-max-attempts">{t("webhooksMaxAttempts")}</Label>
            <Input
              id="webhook-max-attempts"
              max={10}
              min={1}
              onChange={(e) => setMaxAttempts(e.target.value)}
              type="number"
              value={maxAttempts}
            />
          </div>
        </div>
        <div className="flex items-center justify-between rounded-md border px-3 py-2">
          <Label htmlFor="webhook-enabled">{t("webhooksEnabled")}</Label>
          <Switch checked={enabled} id="webhook-enabled" onCheckedChange={setEnabled} />
        </div>
      </div>
    </FormDialog>
  );
}
