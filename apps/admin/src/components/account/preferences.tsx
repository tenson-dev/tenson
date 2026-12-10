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
import { useTranslations } from "use-intl";

import { ADMIN_LOCALE_OPTIONS } from "../../i18n/messages";
import { useAdminPreferences } from "../../i18n/preferences-provider";

const FOLLOW_BROWSER = "browser";
const LOCALE_ITEMS = ADMIN_LOCALE_OPTIONS.map((option) => ({ ...option }));
const TIME_ZONE_ITEMS = SUPPORTED_TIME_ZONES.map((value) => ({ value, label: value }));

export function PreferencesPanel() {
  const t = useTranslations("preferences");
  const { locale, timezonePreference, pending, savePreferences } = useAdminPreferences();
  const initialTimezone = timezonePreference ?? FOLLOW_BROWSER;
  const form = useForm({
    defaultValues: { locale, timezone: initialTimezone },
    onSubmit: async ({ value, formApi }) => {
      const locale = formApi.getFieldMeta("locale")?.isDirty ? value.locale : undefined;
      const timezone = formApi.getFieldMeta("timezone")?.isDirty
        ? value.timezone === FOLLOW_BROWSER
          ? null
          : value.timezone
        : undefined;
      if (locale === undefined && timezone === undefined) return;

      if (await savePreferences({ locale, timezone }, true)) formApi.reset(value);
    },
  });
  const timezoneItems = [
    { value: FOLLOW_BROWSER, label: t("followBrowser") },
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
              value={field.state.value}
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
        {(field) => (
          <Field>
            <FieldLabel htmlFor="preferences-timezone">{t("timezone")}</FieldLabel>
            <Combobox<string>
              allowCustomValue
              disabled={pending}
              items={timezoneItems}
              value={field.state.value}
              onValueChange={(value, details) => {
                const candidate = value?.trim();
                if (candidate === FOLLOW_BROWSER || isTimeZone(candidate)) {
                  field.handleChange(candidate);
                } else {
                  details.cancel();
                }
              }}
            >
              <ComboboxInput id="preferences-timezone" className="w-full" disabled={pending} />
              <ComboboxContent>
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
        )}
      </form.Field>
      <form.Subscribe selector={(state) => state.isDirty}>
        {(isDirty) => (
          <Button disabled={pending || !isDirty} type="submit">
            {t(pending ? "saving" : "save")}
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
}
