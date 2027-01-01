import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { toast } from "@tenson/ui/components/toast";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { IntlProvider } from "use-intl";

import { useApiAction } from "../lib/api/api-action";
import { INVALIDATE_SCOPES, invalidateLocalizedQueries } from "../lib/api/query-keys";
import { bindBrowserRegionalPreferences } from "./browser-regional-preferences";
import { loadAdminMessages } from "./messages";
import {
  type AdminPreferences,
  browserTimeZone,
  readPreferenceCookies,
  setLocaleCookie,
  setTimezoneCookie,
} from "./preferences";
import {
  createRegionalPreferencesController,
  type RegionalPreferencesController,
} from "./regional-preferences-controller";

interface PreferencesContext extends AdminPreferences {
  pending: boolean;
  savePreferences: RegionalPreferencesController["savePreferences"];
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
  const queryClient = useQueryClient();
  const router = useRouter();
  const { run } = useApiAction();
  const [controller] = useState(() =>
    createRegionalPreferencesController(initial, {
      readCookies: readPreferenceCookies,
      writeLocale: setLocaleCookie,
      writeTimeZone: setTimezoneCookie,
      detectTimeZone: browserTimeZone,
      loadMessages: loadAdminMessages,
      persist: (patch, errorMessage, successMessage) =>
        run((api) => api.PATCH("/api/me/preferences", { body: patch }), {
          fallbackError: errorMessage,
          networkError: errorMessage,
          successMessage,
          invalidateKeys:
            patch.timezone !== undefined ? INVALIDATE_SCOPES.notificationPreferences : undefined,
        }),
      async invalidateLocale() {
        await Promise.allSettled([router.invalidate(), invalidateLocalizedQueries(queryClient)]);
      },
      notifyError: (message) => toast.error(message),
      notifySuccess: (message) => toast.success(message),
    }),
  );
  const { preferences, pending } = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useLayoutEffect(() => bindBrowserRegionalPreferences(controller), [controller]);
  useLayoutEffect(() => controller.applyRoutePreferences(initial), [controller, initial]);
  useEffect(() => {
    window.addEventListener("focus", controller.syncTimeZone);
    return () => window.removeEventListener("focus", controller.syncTimeZone);
  }, [controller]);

  return (
    <IntlProvider
      locale={preferences.locale}
      messages={preferences.messages}
      timeZone={preferences.timezone}
    >
      <AdminPreferencesContext
        value={{ ...preferences, pending, savePreferences: controller.savePreferences }}
      >
        {children(preferences)}
      </AdminPreferencesContext>
    </IntlProvider>
  );
}
