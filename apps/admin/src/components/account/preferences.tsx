import { useForm } from "@tanstack/react-form";
import { isTimeZone, SUPPORTED_TIME_ZONES } from "@workspace/shared/i18n";
import { Button } from "@workspace/ui/components/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@workspace/ui/components/combobox";
import { Field, FieldLabel } from "@workspace/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";

import { ADMIN_LOCALE_OPTIONS } from "../../i18n/messages";
import { browserTimeZone } from "../../i18n/preferences";
import { useAdminPreferences } from "../../i18n/preferences-provider";

const LOCALE_ITEMS = ADMIN_LOCALE_OPTIONS.map((option) => ({ ...option }));
const TIME_ZONE_ITEMS = SUPPORTED_TIME_ZONES.map((value) => ({ value, label: value }));

function formatTimeZoneDetail(locale: string, timeZone: string, timestamp: number) {
  const timeZonePart = (language: string, timeZoneName: "longGeneric" | "longOffset") => {
    // Requesting a timeZoneName adds that part to the formatted date.
    return new Intl.DateTimeFormat(language, { timeZone, timeZoneName })
      .formatToParts(timestamp)
      .find((part) => part.type === "timeZoneName")!.value;
  };

  return [
    timeZonePart(locale, "longGeneric"),
    timeZonePart("en-US", "longOffset").replace(/^GMT/, "UTC"),
  ].join(" · ");
}

export function PreferencesPanel() {
  const t = useTranslations("preferences");
  const [timezoneQuery, setTimezoneQuery] = useState<string | null>(null);
  const [browserTime, setBrowserTime] = useState<{ timezone: string; timestamp: number }>();
  const { locale, timezone, timezonePreference, defaultTimezone, pending, savePreferences } =
    useAdminPreferences();

  useEffect(() => {
    // Read the current offset after hydration and refresh it when the user returns to the page.
    const readBrowserTime = () => {
      setBrowserTime({ timezone: browserTimeZone(defaultTimezone), timestamp: Date.now() });
    };
    readBrowserTime();
    window.addEventListener("focus", readBrowserTime);
    return () => window.removeEventListener("focus", readBrowserTime);
  }, [defaultTimezone]);

  const automaticTimezone =
    timezonePreference === null ? timezone : (browserTime?.timezone ?? defaultTimezone);
  const automaticTimezoneLabel = t("automaticTimezone", {
    timezone: browserTime
      ? formatTimeZoneDetail(locale, automaticTimezone, browserTime.timestamp)
      : automaticTimezone,
  });
  // Unedited fields read the applied preferences while the form holds only its draft patch.
  const emptyDraft: Parameters<typeof savePreferences>[0] = {};
  const form = useForm({
    defaultValues: emptyDraft,
    onSubmit: async ({ value, formApi }) => {
      if (value.locale === undefined && value.timezone === undefined) return;
      if (await savePreferences(value, true)) formApi.reset();
    },
  });
  const timezoneItems = [
    ...TIME_ZONE_ITEMS,
    ...(timezonePreference && !SUPPORTED_TIME_ZONES.includes(timezonePreference)
      ? [{ value: timezonePreference, label: timezonePreference }]
      : []),
  ];

  return (
    <form
      className="max-w-lg space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <form.Field name="locale">
        {(field) => (
          <Field>
            <FieldLabel htmlFor="preferences-locale">{t("language")}</FieldLabel>
            <Select
              disabled={pending}
              items={LOCALE_ITEMS}
              value={field.state.value ?? locale}
              onValueChange={(value) => {
                if (value) field.handleChange(value);
              }}
            >
              <SelectTrigger id="preferences-locale" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LOCALE_ITEMS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
      </form.Field>
      <form.Field name="timezone">
        {(field) => {
          const draftTimezone = field.state.value;
          const selectedTimezone = draftTimezone === undefined ? timezonePreference : draftTimezone;

          return (
            <Field>
              <div className="flex items-center justify-between gap-3">
                <FieldLabel htmlFor="preferences-timezone">{t("timezone")}</FieldLabel>
                {selectedTimezone !== null && (
                  <Button
                    className="h-auto p-0"
                    disabled={pending}
                    onClick={() => {
                      setTimezoneQuery(null);
                      field.handleChange(timezonePreference === null ? undefined : null);
                    }}
                    size="sm"
                    type="button"
                    variant="link"
                  >
                    {t("restoreAutomaticTimezone")}
                  </Button>
                )}
              </div>
              <Combobox<string>
                allowCustomValue
                disabled={pending}
                items={timezoneItems}
                value={selectedTimezone}
                query={timezoneQuery ?? selectedTimezone ?? ""}
                onQueryChange={(query, { reason }) => {
                  setTimezoneQuery(reason === "input-change" ? query : null);
                }}
                onOpenChange={(open) => {
                  if (!open) setTimezoneQuery(null);
                }}
                onValueChange={(value, details) => {
                  const candidate = value?.trim();
                  if (!isTimeZone(candidate)) {
                    details.cancel();
                    return;
                  }
                  field.handleChange(candidate === timezonePreference ? undefined : candidate);
                }}
              >
                <ComboboxInput
                  id="preferences-timezone"
                  className="w-full [&_input]:placeholder:text-foreground"
                  disabled={pending}
                  placeholder={selectedTimezone === null ? automaticTimezoneLabel : undefined}
                />
                <ComboboxContent anchor='[data-slot="input-group"]:has(> #preferences-timezone)'>
                  <ComboboxList>
                    {(item: { value: string; label: string }) => (
                      <ComboboxItem key={item.value} value={item.value}>
                        {item.label}
                      </ComboboxItem>
                    )}
                  </ComboboxList>
                </ComboboxContent>
              </Combobox>
            </Field>
          );
        }}
      </form.Field>
      <form.Subscribe
        selector={({ values }) => values.locale !== undefined || values.timezone !== undefined}
      >
        {(hasDraft) => (
          <Button disabled={pending || !hasDraft} type="submit">
            {t(pending ? "saving" : "save")}
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
}
