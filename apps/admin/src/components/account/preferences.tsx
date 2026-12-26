import { SlidersHorizontalIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tenson/ui/components/card";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";

import { ADMIN_LOCALE_OPTIONS } from "../../i18n/messages";
import { browserTimeZone } from "../../i18n/preferences";
import { useAdminPreferences } from "../../i18n/preferences-provider";
import { useAdminForm } from "../form/admin-form";
import { TimeZoneCombobox } from "../form/time-zone-combobox";

const LOCALE_ITEMS = ADMIN_LOCALE_OPTIONS.map((option) => ({ ...option }));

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
  const form = useAdminForm({
    defaultValues: emptyDraft,
    onSubmit: async ({ value, formApi }) => {
      if (value.locale === undefined && value.timezone === undefined) return;
      if (await savePreferences(value, true)) formApi.reset();
    },
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
          <HugeiconsIcon aria-hidden="true" className="size-4" icon={SlidersHorizontalIcon} />
        </div>
        <div className="min-w-0 space-y-1">
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <form.AppForm>
          <form.Form className="space-y-5" blocked={pending} protectUnsaved>
            <div className="grid gap-5 sm:grid-cols-2">
              <form.AppField name="locale">
                {(field) => (
                  <field.Select
                    id="preferences-locale"
                    label={t("language")}
                    disabled={pending}
                    fieldClassName="gap-3"
                    items={LOCALE_ITEMS}
                    onValueChange={(value) =>
                      field.handleChange(value === locale ? undefined : value)
                    }
                    value={field.state.value ?? locale}
                  />
                )}
              </form.AppField>
              <form.AppField name="timezone">
                {(field) => {
                  const draftTimezone = field.state.value;
                  const selectedTimezone =
                    draftTimezone === undefined ? timezonePreference : draftTimezone;

                  return (
                    <field.Control
                      id="preferences-timezone"
                      label={t("timezone")}
                      fieldClassName="gap-3"
                      labelAction={
                        selectedTimezone !== null ? (
                          <Button
                            className="h-auto p-0"
                            disabled={pending}
                            onClick={() => {
                              field.handleChange(timezonePreference === null ? undefined : null);
                            }}
                            size="sm"
                            type="button"
                            variant="link"
                          >
                            {t("restoreAutomaticTimezone")}
                          </Button>
                        ) : undefined
                      }
                    >
                      {(attrs) => (
                        <TimeZoneCombobox
                          {...attrs}
                          className="w-full [&_input]:placeholder:text-foreground"
                          disabled={pending}
                          onValueChange={(value) =>
                            field.handleChange(value === timezonePreference ? undefined : value)
                          }
                          placeholder={
                            selectedTimezone === null ? automaticTimezoneLabel : undefined
                          }
                          value={selectedTimezone}
                        />
                      )}
                    </field.Control>
                  );
                }}
              </form.AppField>
            </div>
            <form.Subscribe
              selector={({ values }) =>
                values.locale !== undefined || values.timezone !== undefined
              }
            >
              {(hasDraft) => (
                <div className="flex justify-end pt-1">
                  <Button disabled={pending || !hasDraft} type="submit">
                    {t(pending ? "saving" : "save")}
                  </Button>
                </div>
              )}
            </form.Subscribe>
          </form.Form>
        </form.AppForm>
      </CardContent>
    </Card>
  );
}
