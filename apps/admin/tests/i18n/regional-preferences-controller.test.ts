import { DEFAULT_TIMEZONE, formatTimeZoneCookie, type Locale } from "@workspace/shared/i18n";
import { describe, expect, it, vi } from "vitest";

import { type AdminMessages, loadAdminMessages } from "@/i18n/messages";
import zh from "@/i18n/messages/zh-CN";
import type { AdminPreferences } from "@/i18n/preferences";
import {
  createRegionalPreferencesController,
  type PreferencesPatch,
} from "@/i18n/regional-preferences-controller";

function setup(overrides: Partial<AdminPreferences> = {}) {
  const initial: AdminPreferences = {
    locale: "zh-CN",
    timezone: DEFAULT_TIMEZONE,
    timezonePreference: null,
    defaultTimezone: DEFAULT_TIMEZONE,
    authenticated: true,
    impersonating: false,
    messages: zh,
    ...overrides,
  };
  const cookies: { localeCookie?: Locale; timezoneCookie?: string } = {
    localeCookie: initial.locale,
    timezoneCookie: formatTimeZoneCookie(initial.timezone, initial.timezonePreference === null),
  };
  const detectTimeZone = vi.fn(() => initial.timezone);
  const loadMessages = vi.fn(loadAdminMessages);
  const persist = vi.fn(
    async (_patch: PreferencesPatch, _error: string, _success?: string) => true,
  );
  const invalidateLocale = vi.fn(async () => {});
  const notifyError = vi.fn();
  const notifySuccess = vi.fn();
  const writeTimeZone = vi.fn((timezone: string, followsBrowser: boolean) => {
    cookies.timezoneCookie = formatTimeZoneCookie(timezone, followsBrowser);
  });
  const controller = createRegionalPreferencesController(initial, {
    readCookies: () => ({ ...cookies }),
    writeLocale: (locale: Locale) => {
      cookies.localeCookie = locale;
    },
    writeTimeZone,
    detectTimeZone,
    loadMessages,
    persist,
    invalidateLocale,
    notifyError,
    notifySuccess,
  });
  return {
    initial,
    controller,
    cookies,
    detectTimeZone,
    loadMessages,
    persist,
    invalidateLocale,
    notifyError,
    notifySuccess,
    writeTimeZone,
  };
}

describe("client Locale and Time Zone preferences", () => {
  it("hot switches the catalog and request headers before persisting and refetching", async () => {
    const { controller, cookies, loadMessages, persist, invalidateLocale } = setup();
    const catalog = Promise.withResolvers<AdminMessages>();
    loadMessages.mockReturnValueOnce(catalog.promise);
    function expectCurrentPresentation() {
      expect(controller.getHeaders()).toEqual({
        "accept-language": "en-US",
        "x-timezone": "America/New_York",
      });
      expect(controller.getPresentation().translate("auth.loginTitle")).toBe("Sign in to Admin");
    }
    persist.mockImplementationOnce(async () => {
      expectCurrentPresentation();
      return true;
    });
    invalidateLocale.mockImplementationOnce(async () => expectCurrentPresentation());
    const save = controller.savePreferences({ locale: "en-US", timezone: "America/New_York" });
    expect(controller.getHeaders()["accept-language"]).toBe("zh-CN");
    expect(controller.getSnapshot().pending).toBe(true);

    catalog.resolve(await loadAdminMessages("en-US"));
    await expect(save).resolves.toBe(true);
    expect(controller.getSnapshot()).toMatchObject({
      preferences: { locale: "en-US", timezonePreference: "America/New_York" },
      pending: false,
    });
    expect(cookies).toEqual({
      localeCookie: "en-US",
      timezoneCookie: "America/New_York",
    });
    expect(persist).toHaveBeenCalledWith(
      { locale: "en-US", timezone: "America/New_York" },
      expect.any(String),
      undefined,
    );
    expect(invalidateLocale).toHaveBeenCalledOnce();
    expect(loadMessages).toHaveBeenCalledOnce();
  });

  it("retains the current Locale and Cookie when its next catalog cannot be loaded", async () => {
    const { controller, cookies, loadMessages, persist, invalidateLocale, notifyError } = setup();
    loadMessages.mockRejectedValueOnce(new Error("catalog unavailable"));
    await expect(controller.savePreferences({ locale: "ja-JP" })).resolves.toBe(false);
    expect(controller.getPresentation().translate("auth.loginTitle")).toBe("管理后台登录");
    expect(controller.getSnapshot().pending).toBe(false);
    expect(cookies.localeCookie).toBe("zh-CN");
    expect(notifyError).toHaveBeenCalledWith(zh.preferences.loadError);
    expect(invalidateLocale).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it("updates the operator Cookie during Impersonation without writing to the target User", async () => {
    const { controller, cookies, persist, notifySuccess } = setup({ impersonating: true });
    await expect(
      controller.savePreferences({ locale: "ja-JP", timezone: "Asia/Tokyo" }, true),
    ).resolves.toBe(true);
    expect(cookies).toEqual({ localeCookie: "ja-JP", timezoneCookie: "Asia/Tokyo" });
    expect(controller.getHeaders()).toEqual({
      "accept-language": "ja-JP",
      "x-timezone": "Asia/Tokyo",
    });
    expect(notifySuccess).toHaveBeenCalledWith(
      controller.getPresentation().translate("preferences.saved"),
    );
    expect(persist).not.toHaveBeenCalled();
  });

  it("syncs a first anonymous visit from SSR to the device without persisting a User preference", () => {
    const { initial, controller, cookies, detectTimeZone, writeTimeZone, persist } = setup({
      authenticated: false,
      timezone: "Europe/Paris",
      defaultTimezone: "Europe/Paris",
    });
    delete cookies.localeCookie;
    delete cookies.timezoneCookie;
    detectTimeZone.mockReturnValue("America/New_York");
    expect(controller.getHeaders()["x-timezone"]).toBe("Europe/Paris");

    controller.applyRoutePreferences(initial);

    expect(detectTimeZone).toHaveBeenCalledWith("Europe/Paris");
    expect(controller.getHeaders()["x-timezone"]).toBe("America/New_York");
    expect(cookies).toEqual({ timezoneCookie: "browser:America/New_York" });
    expect(writeTimeZone).toHaveBeenCalledOnce();
    expect(persist).not.toHaveBeenCalled();

    controller.applyRoutePreferences({
      ...initial,
      authenticated: true,
      timezone: "Asia/Tokyo",
      timezonePreference: "Asia/Tokyo",
    });

    expect(controller.getHeaders()["x-timezone"]).toBe("Asia/Tokyo");
    expect(cookies.timezoneCookie).toBe("Asia/Tokyo");
    expect(persist).not.toHaveBeenCalled();
  });

  it("reads the latest Cookie on focus when the device Time Zone changes back", () => {
    const { controller, cookies, detectTimeZone, writeTimeZone, persist } = setup({
      timezone: "America/New_York",
    });
    detectTimeZone.mockReturnValue("Asia/Tokyo");
    controller.syncTimeZone();
    expect(cookies.timezoneCookie).toBe("browser:Asia/Tokyo");

    detectTimeZone.mockReturnValue("America/New_York");
    controller.syncTimeZone();
    expect(cookies.timezoneCookie).toBe("browser:America/New_York");
    expect(controller.getHeaders()["x-timezone"]).toBe("America/New_York");
    controller.syncTimeZone();
    expect(writeTimeZone).toHaveBeenCalledTimes(2);
    expect(persist).not.toHaveBeenCalled();
  });

  it("respects a fixed Time Zone written by another tab", () => {
    const { controller, cookies, detectTimeZone, writeTimeZone } = setup();
    detectTimeZone.mockReturnValue("America/New_York");
    cookies.timezoneCookie = "Europe/London";

    controller.syncTimeZone();

    expect(controller.getHeaders()["x-timezone"]).toBe("Europe/London");
    expect(controller.getSnapshot().preferences.timezonePreference).toBe("Europe/London");
    expect(writeTimeZone).not.toHaveBeenCalled();
  });
});
