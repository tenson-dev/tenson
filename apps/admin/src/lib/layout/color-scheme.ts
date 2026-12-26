import {
  type ColorScheme,
  type ColorSchemeValue,
  createColorScheme,
  createCookieStorage,
} from "@ui-sdk/core";
import { createContext, useContext } from "react";

const COLOR_SCHEME_COOKIE = "admin-color-scheme";

export function readAdminColorScheme(cookie?: string | null): ColorSchemeValue {
  return createColorScheme({
    storage: createCookieStorage(COLOR_SCHEME_COOKIE, { cookie }),
  }).get().value;
}

export function createAdminColorScheme(value: ColorSchemeValue) {
  return createColorScheme({
    defaultValue: value,
    storage: createCookieStorage(COLOR_SCHEME_COOKIE),
    global: true,
  });
}

export const AdminColorSchemeContext = createContext<ColorScheme | null>(null);

export function useAdminColorScheme() {
  const colorScheme = useContext(AdminColorSchemeContext);
  if (!colorScheme) {
    throw new Error("useAdminColorScheme must be used within the Admin document");
  }
  return colorScheme;
}
