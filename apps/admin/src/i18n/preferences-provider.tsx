import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { type Locale, readTimeZoneCookie } from "@workspace/shared/i18n";
import { toast } from "@workspace/ui/components/toast";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { IntlProvider } from "use-intl";

import { useApiAction } from "../lib/api-action";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../lib/query-keys";
import { createAdminTranslator, loadAdminMessages } from "./messages";
import {
  type AdminPreferences,
  browserTimeZone,
  readPreferenceCookies,
  setLocaleCookie,
  setTimezoneCookie,
} from "./preferences";

interface PreferencesPatch {
  locale?: Locale;
  timezone?: string | null;
}

interface PreferencesContext extends AdminPreferences {
  pending: boolean;
  savePreferences: (patch: PreferencesPatch, showSuccess?: boolean) => Promise<boolean>;
}

const AdminPreferencesContext = createContext<PreferencesContext | null>(null);

export function useAdminPreferences() {
  const preferences = useContext(AdminPreferencesContext);
  if (!preferences) throw new Error("Admin preferences are only available inside the document");
  return preferences;
}

export function AdminPreferencesProvider({
  initial,
  children,
}: {
  initial: AdminPreferences;
  children: (preferences: AdminPreferences) => ReactNode;
}) {
  const [override, setOverride] = useState<{
    from: AdminPreferences;
    value: AdminPreferences;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const queryClient = useQueryClient();
  const router = useRouter();
  const action = useApiAction();

  const current = override?.from === initial ? override.value : initial;

  useEffect(() => {
    if (!current.authenticated || current.impersonating) return;

    // Capture the operator's preferences before entering Impersonation, including device defaults.
    const { localeCookie, timezoneCookie } = readPreferenceCookies();
    if (localeCookie !== current.locale) setLocaleCookie(current.locale);

    const followsBrowser = current.timezonePreference === null;
    const syncTimezone = () => {
      const timezone = followsBrowser ? browserTimeZone(current.defaultTimezone) : current.timezone;
      const saved = readTimeZoneCookie(timezoneCookie);
      if (saved?.timezone !== timezone || saved.followsBrowser !== followsBrowser) {
        setTimezoneCookie(timezone, followsBrowser);
      }
      if (current.timezone !== timezone) {
        setOverride({ from: initial, value: { ...current, timezone } });
      }
    };
    syncTimezone();

    if (followsBrowser) {
      window.addEventListener("focus", syncTimezone);
      return () => window.removeEventListener("focus", syncTimezone);
    }
    return undefined;
  }, [current, initial]);

  const savePreferences = async (
    patch: PreferencesPatch,
    showSuccess = false,
  ): Promise<boolean> => {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);

    try {
      const locale = patch.locale ?? current.locale;
      const timezonePreference =
        patch.timezone === undefined ? current.timezonePreference : patch.timezone;
      const timezone =
        patch.timezone === undefined
          ? current.timezone
          : (patch.timezone ?? browserTimeZone(current.defaultTimezone));
      const changedLocale = locale !== current.locale;

      let messages = current.messages;
      if (changedLocale) {
        try {
          messages = await loadAdminMessages(locale);
        } catch {
          toast.error(createAdminTranslator(current)("preferences.loadError"));
          return false;
        }
      }

      const next = { ...current, locale, timezone, timezonePreference, messages };
      const t = createAdminTranslator(next);
      if (patch.locale !== undefined) setLocaleCookie(locale);
      if (patch.timezone !== undefined) setTimezoneCookie(timezone, timezonePreference === null);
      setOverride({ from: initial, value: next });

      const persist =
        current.authenticated && !current.impersonating
          ? action.run((api) => api.PATCH("/api/me/preferences", { body: patch }), {
              fallbackError: t("preferences.saveError"),
              networkError: t("preferences.saveError"),
              successMessage: showSuccess ? t("preferences.saved") : undefined,
            })
          : Promise.resolve(true);
      if (showSuccess && current.impersonating) toast.success(t("preferences.saved"));

      if (changedLocale) {
        // Dictionary Item labels switch from the cached language map, so their query stays cached.
        await Promise.allSettled([
          router.invalidate(),
          invalidateQueryScope(queryClient, INVALIDATE_SCOPES.locale),
        ]);
      }
      return await persist;
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <IntlProvider locale={current.locale} messages={current.messages} timeZone={current.timezone}>
      <AdminPreferencesContext value={{ ...current, pending, savePreferences }}>
        {children(current)}
      </AdminPreferencesContext>
    </IntlProvider>
  );
}
