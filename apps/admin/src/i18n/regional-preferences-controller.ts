import { type Locale, readTimeZoneCookie } from "@workspace/shared/i18n";

import { type AdminMessages, createAdminTranslator } from "./messages";
import type { AdminPreferences } from "./preferences";

export interface PreferencesPatch {
  locale?: Locale;
  timezone?: string | null;
}

interface RegionalPreferencesAdapters {
  readCookies: () => { localeCookie?: string | null; timezoneCookie?: string | null };
  writeLocale: (locale: Locale) => void;
  writeTimeZone: (timezone: string, followsBrowser: boolean) => void;
  detectTimeZone: (defaultTimezone: string) => string;
  loadMessages: (locale: Locale) => Promise<AdminMessages>;
  persist: (
    patch: PreferencesPatch,
    errorMessage: string,
    successMessage?: string,
  ) => Promise<boolean>;
  invalidateLocale: () => Promise<void>;
  notifyError: (message: string) => void;
  notifySuccess: (message: string) => void;
}

export interface RegionalPresentation {
  locale: Locale;
  translate: ReturnType<typeof createAdminTranslator>;
}

export function createRegionalPreferencesController(
  initial: AdminPreferences,
  adapters: RegionalPreferencesAdapters,
) {
  let routeInitial = initial;
  let snapshot = { preferences: initial, pending: false };
  let presentation: RegionalPresentation = {
    locale: initial.locale,
    translate: createAdminTranslator(initial),
  };
  const listeners = new Set<() => void>();

  function update(preferences: AdminPreferences, pending = snapshot.pending) {
    const previous = snapshot.preferences;
    if (preferences === previous && pending === snapshot.pending) return;
    if (
      preferences.locale !== previous.locale ||
      preferences.messages !== previous.messages ||
      preferences.timezone !== previous.timezone
    ) {
      presentation = { locale: preferences.locale, translate: createAdminTranslator(preferences) };
    }
    snapshot = { preferences, pending };
    for (const listener of listeners) listener();
  }

  function syncTimeZonePreference(
    timezonePreference: string | null,
    saved: ReturnType<typeof readTimeZoneCookie>,
  ) {
    const { preferences } = snapshot;
    const timezone = timezonePreference ?? adapters.detectTimeZone(preferences.defaultTimezone);
    const followsBrowser = timezonePreference === null;
    if (saved?.timezone !== timezone || saved.followsBrowser !== followsBrowser) {
      adapters.writeTimeZone(timezone, followsBrowser);
    }
    if (
      timezone !== preferences.timezone ||
      timezonePreference !== preferences.timezonePreference
    ) {
      update({ ...preferences, timezone, timezonePreference });
    }
  }

  function syncTimeZone() {
    const { preferences } = snapshot;
    if (preferences.impersonating) return;

    // Another tab may have changed both the effective Time Zone and the preference mode.
    const saved = readTimeZoneCookie(adapters.readCookies().timezoneCookie);
    const timezonePreference = saved
      ? saved.followsBrowser
        ? null
        : saved.timezone
      : preferences.timezonePreference;
    syncTimeZonePreference(timezonePreference, saved);
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getHeaders(): Record<string, string> {
      const { locale, timezone } = snapshot.preferences;
      return { "accept-language": locale, "x-timezone": timezone };
    },
    getPresentation: () => presentation,
    syncTimeZone,
    applyRoutePreferences(next: AdminPreferences) {
      if (next !== routeInitial) {
        routeInitial = next;
        update(next);
      }

      const { preferences } = snapshot;
      if (preferences.impersonating) return;

      const { localeCookie, timezoneCookie } = adapters.readCookies();
      // Mirror the User's resolved preferences before entering Impersonation. A first anonymous
      // visit only records its detected device Time Zone so Locale can still follow negotiation.
      if (preferences.authenticated && localeCookie !== preferences.locale) {
        adapters.writeLocale(preferences.locale);
      }
      const saved = readTimeZoneCookie(timezoneCookie);
      const timezonePreference =
        saved && !saved.followsBrowser ? saved.timezone : preferences.timezonePreference;
      syncTimeZonePreference(timezonePreference, saved);
    },
    async savePreferences(
      this: void,
      patch: PreferencesPatch,
      showSuccess = false,
    ): Promise<boolean> {
      if (snapshot.pending) return false;
      const started = snapshot.preferences;
      update(started, true);

      try {
        let messages: AdminMessages | undefined;
        if (patch.locale !== undefined && patch.locale !== snapshot.preferences.locale) {
          try {
            messages = await adapters.loadMessages(patch.locale);
          } catch {
            adapters.notifyError(presentation.translate("preferences.loadError"));
            return false;
          }
        }

        const current = snapshot.preferences;
        const locale = patch.locale ?? current.locale;
        const timezonePreference =
          patch.timezone === undefined ? current.timezonePreference : patch.timezone;
        const timezone =
          patch.timezone === undefined
            ? current.timezone
            : (patch.timezone ?? adapters.detectTimeZone(current.defaultTimezone));
        if (patch.locale !== undefined) adapters.writeLocale(locale);
        if (patch.timezone !== undefined)
          adapters.writeTimeZone(timezone, timezonePreference === null);

        // Query refetches and the preference write read the new headers synchronously.
        update({
          ...current,
          locale,
          timezone,
          timezonePreference,
          messages: messages ?? current.messages,
        });
        const { translate } = presentation;
        const successMessage = showSuccess ? translate("preferences.saved") : undefined;
        const inImpersonation = started.impersonating || current.impersonating;
        const persist =
          started.authenticated && current.authenticated && !inImpersonation
            ? adapters.persist(patch, translate("preferences.saveError"), successMessage)
            : Promise.resolve(true);
        if (inImpersonation && successMessage) adapters.notifySuccess(successMessage);
        const [saved] = await Promise.all([
          persist,
          locale !== current.locale ? adapters.invalidateLocale() : undefined,
        ]);
        return saved;
      } finally {
        update(snapshot.preferences, false);
      }
    },
  };
}

export type RegionalPreferencesController = ReturnType<typeof createRegionalPreferencesController>;
