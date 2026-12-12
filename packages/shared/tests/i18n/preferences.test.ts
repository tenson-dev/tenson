import { isTimeZone, resolveLocale, resolveRegionalPreferences } from "@workspace/shared/i18n";
import { describe, expect, it } from "vitest";

describe("Locale and Time Zone resolution", () => {
  it.each([
    ["zh-Hant-TW", "zh-CN"],
    ["en-GB,en;q=0.8", "en-US"],
    ["zh-CN;q=0.1, ja;q=0.7, en-US;q=0.8", "en-US"],
    ["fr;q=1, JA-JP;q=0.9, en;q=0.9", "ja-JP"],
    ["fr, *;q=0.2, en;q=0, ja;q=2", "zh-CN"],
    ["en;q=bogus, ja;q=0.2", "ja-JP"],
    ["ja-x, en-US;q=0.8", "en-US"],
    [undefined, "zh-CN"],
  ])("resolves %s to %s", (header, expected) => {
    expect(resolveLocale(header)).toBe(expected);
  });

  it.each(["UTC", "Asia/Tokyo", "America/New_York", "Asia/Calcutta", "Asia/Kolkata", "Etc/GMT+5"])(
    "accepts the IANA Time Zone %s",
    (value) => {
      expect(isTimeZone(value)).toBe(true);
    },
  );

  it.each([null, "", "Asia/Invalid", "+05:00", "-08"])("rejects %s", (value) => {
    expect(isTimeZone(value)).toBe(false);
  });

  it("resolves headers, cookies, User preferences, and browser/System Setting defaults in order", () => {
    const sources = {
      acceptLanguage: "en-CA",
      timezoneHeader: "UTC",
      localeCookie: "zh-CN",
      timezoneCookie: "Asia/Tokyo",
      user: { locale: "ja-JP", timezone: "America/New_York" },
      browserAcceptLanguage: "en-US",
      defaultLocale: "ja-JP",
      defaultTimezone: "Asia/Singapore",
    } as const;
    expect(resolveRegionalPreferences(sources)).toEqual({ locale: "en-US", timezone: "UTC" });

    const invalidHeaders = { ...sources, acceptLanguage: "fr", timezoneHeader: "Invalid" };
    expect(resolveRegionalPreferences(invalidHeaders)).toEqual({
      locale: "zh-CN",
      timezone: "Asia/Tokyo",
    });

    const noCookies = { ...invalidHeaders, localeCookie: undefined, timezoneCookie: undefined };
    expect(resolveRegionalPreferences(noCookies)).toEqual({
      locale: "ja-JP",
      timezone: "America/New_York",
    });
    expect(resolveRegionalPreferences({ ...noCookies, impersonating: true })).toEqual({
      locale: "en-US",
      timezone: "Asia/Singapore",
    });
    expect(
      resolveRegionalPreferences({
        ...noCookies,
        impersonating: true,
        browserAcceptLanguage: "fr",
      }),
    ).toEqual({ locale: "ja-JP", timezone: "Asia/Singapore" });
  });

  it("prefers a saved fixed Time Zone to a device observation from an anonymous visit", () => {
    const sources = {
      timezoneCookie: "browser:Europe/Paris",
      user: { locale: null, timezone: "Asia/Tokyo" },
      defaultTimezone: "UTC",
    };
    expect(resolveRegionalPreferences(sources).timezone).toBe("Asia/Tokyo");
    expect(resolveRegionalPreferences({ ...sources, impersonating: true }).timezone).toBe(
      "Europe/Paris",
    );
  });
});
