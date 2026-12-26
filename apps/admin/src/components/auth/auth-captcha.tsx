import type { ApiComponents } from "@tenson/api-client";
import type { AltchaWidgetElement } from "altcha";
import type {} from "altcha/types/react";
import { useEffect, useRef } from "react";
import { useLocale } from "use-intl";

import { apiFetchClient } from "../../lib/api/client";
import { TurnstileWidget } from "./turnstile-widget";

type Captcha = ApiComponents["schemas"]["AuthConfigResponse"]["captcha"];

export function captchaRequired(captcha: Captcha) {
  return (
    captcha.provider === "altcha" ||
    (captcha.provider === "cloudflare-turnstile" && Boolean(captcha.siteKey))
  );
}

interface CaptchaProps {
  captcha: Captcha;
  onTokenChange: (token: string) => void;
  resetNonce: number;
}

export function AuthCaptcha({ captcha, ...props }: CaptchaProps) {
  if (captcha.provider === "altcha") return <Altcha key={props.resetNonce} {...props} />;
  if (captcha.provider === "cloudflare-turnstile" && captcha.siteKey) {
    return <TurnstileWidget siteKey={captcha.siteKey} {...props} />;
  }
  return null;
}

function Altcha({ onTokenChange }: Pick<CaptchaProps, "onTokenChange">) {
  const locale = useLocale();
  const ref = useRef<AltchaWidgetElement | null>(null);
  const onToken = useRef(onTokenChange);
  useEffect(() => {
    onToken.current = onTokenChange;
  }, [onTokenChange]);

  useEffect(() => {
    const widget = ref.current;
    if (!widget) return;
    let active = true;
    const update = (event: Event) => {
      const { payload, state } = (event as CustomEvent<{ state: string; payload: string | null }>)
        .detail;
      onToken.current(state === "verified" ? (payload ?? "") : "");
    };
    widget.addEventListener("statechange", update);
    void Promise.all([import("altcha"), import("altcha/i18n/asia")]).then(async () => {
      if (!active) return;
      await widget.configure({
        humanInteractionSignature: false,
        workers: 1,
        // The widget uses the same generated client as both credential forms.
        fetch: async (_input, options) => {
          const { response } = await apiFetchClient.GET("/api/auth/altcha/challenge", {
            parseAs: "stream",
            signal: options?.signal ?? undefined,
          });
          return response;
        },
      });
    });
    return () => {
      active = false;
      widget.removeEventListener("statechange", update);
    };
  }, []);

  return (
    <altcha-widget
      ref={(element) => {
        ref.current = element as AltchaWidgetElement | null;
      }}
      challenge="/api/auth/altcha/challenge"
      language={locale}
    />
  );
}
