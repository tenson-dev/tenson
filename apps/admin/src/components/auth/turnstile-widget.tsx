import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile";
import { usePreference } from "@ui-sdk/react/preferences";
import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { useAdminColorScheme } from "../../lib/layout/color-scheme";

interface TurnstileWidgetProps {
  siteKey: string;
  resetNonce: number;
  onTokenChange: (token: string) => void;
}

export function TurnstileWidget({ siteKey, resetNonce, onTokenChange }: TurnstileWidgetProps) {
  const t = useTranslations("auth");
  const locale = useLocale();
  const { resolved } = usePreference(useAdminColorScheme());
  const turnstileRef = useRef<TurnstileInstance | undefined>(undefined);
  const onTokenChangeRef = useRef(onTokenChange);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    onTokenChangeRef.current = onTokenChange;
  }, [onTokenChange]);

  useEffect(() => {
    if (resetNonce > 0) {
      turnstileRef.current?.reset();
      onTokenChangeRef.current("");
    }
  }, [resetNonce]);

  useEffect(() => {
    onTokenChangeRef.current("");
  }, [locale]);

  if (!siteKey) {
    return null;
  }

  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-muted-foreground">{t("captcha")}</div>
      {loadFailed ? (
        <div
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          role="alert"
        >
          {t("captchaLoadFailed")}
        </div>
      ) : (
        <Turnstile
          key={locale}
          className="min-h-16.25"
          onError={() => {
            onTokenChangeRef.current("");
          }}
          onExpire={() => {
            onTokenChangeRef.current("");
          }}
          onSuccess={(token) => {
            setLoadFailed(false);
            onTokenChangeRef.current(token);
          }}
          options={{
            language: locale === "zh-CN" ? locale : new Intl.Locale(locale).language,
            theme: resolved === "dark" ? "dark" : "light",
          }}
          ref={turnstileRef}
          scriptOptions={{
            onError: () => {
              setLoadFailed(true);
              onTokenChangeRef.current("");
            },
          }}
          siteKey={siteKey}
        />
      )}
    </div>
  );
}
