"use client";

import { pageLocale, toLocale } from "@ui-sdk/core";
import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from "react";

const defaultLocale = "zh-CN";
const UiLocaleContext = createContext<string | undefined>(undefined);

export function UiLocaleProvider({ locale, children }: { locale: string; children: ReactNode }) {
  return createElement(UiLocaleContext, { value: toLocale(locale) }, children);
}

function subscribeToPageLocale(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  return () => observer.disconnect();
}

const subscribeToProviderLocale = () => () => {};
const readPageLocale = () => pageLocale() ?? defaultLocale;

export function useUiLocale(locale?: string): string {
  const inheritedLocale = useContext(UiLocaleContext);
  const providedLocale = toLocale(locale) ?? inheritedLocale;

  // Standalone components read the DOM after hydration, while SSR uses the request's provider.
  return useSyncExternalStore(
    providedLocale ? subscribeToProviderLocale : subscribeToPageLocale,
    providedLocale ? () => providedLocale : readPageLocale,
    () => providedLocale ?? defaultLocale,
  );
}

export type UiLanguage = "zh" | "en" | "ja";

export function uiLanguage(locale: string): UiLanguage {
  const language = new Intl.Locale(locale).language;
  return language === "en" || language === "ja" ? language : "zh";
}
