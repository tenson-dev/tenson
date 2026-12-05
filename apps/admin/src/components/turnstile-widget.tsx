import { useEffect, useRef, useState } from "react";

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: "auto" | "light" | "dark";
      callback: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    },
  ) => string;
  remove: (widgetId: string) => void;
  reset: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_ID = "cf-turnstile-script";
const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TurnstileWidgetProps {
  siteKey: string;
  resetNonce: number;
  onTokenChange: (token: string) => void;
}

export function TurnstileWidget({ siteKey, resetNonce, onTokenChange }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenChangeRef = useRef(onTokenChange);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    onTokenChangeRef.current = onTokenChange;
  }, [onTokenChange]);

  useEffect(() => {
    if (!siteKey) return;

    let cancelled = false;

    const mountWidget = () => {
      if (cancelled || !containerRef.current || !window.turnstile || widgetIdRef.current) {
        return;
      }
      setLoadFailed(false);
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        theme: "auto",
        callback: (token) => {
          onTokenChangeRef.current(token);
        },
        "expired-callback": () => {
          onTokenChangeRef.current("");
        },
        "error-callback": () => {
          onTokenChangeRef.current("");
        },
      });
    };

    const handleScriptError = () => {
      if (cancelled) return;
      setLoadFailed(true);
      onTokenChangeRef.current("");
    };

    let attachedScript: HTMLScriptElement | null = null;

    if (window.turnstile) {
      mountWidget();
    } else {
      const existing = document.getElementById(TURNSTILE_SCRIPT_ID);
      if (existing instanceof HTMLScriptElement) {
        attachedScript = existing;
      } else {
        const script = document.createElement("script");
        script.id = TURNSTILE_SCRIPT_ID;
        script.src = TURNSTILE_SCRIPT_SRC;
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
        attachedScript = script;
      }
      attachedScript.addEventListener("load", mountWidget);
      attachedScript.addEventListener("error", handleScriptError);
    }

    return () => {
      cancelled = true;
      if (attachedScript) {
        attachedScript.removeEventListener("load", mountWidget);
        attachedScript.removeEventListener("error", handleScriptError);
      }
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [siteKey]);

  useEffect(() => {
    if (resetNonce > 0 && widgetIdRef.current && window.turnstile) {
      window.turnstile.reset(widgetIdRef.current);
      onTokenChangeRef.current("");
    }
  }, [resetNonce]);

  if (!siteKey) {
    return null;
  }

  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-muted-foreground">人机安全验证</div>
      {loadFailed ? (
        <div
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          role="alert"
        >
          人机验证组件加载失败，请检查网络连接或刷新页面重试。
        </div>
      ) : (
        <div className="min-h-16.25" ref={containerRef} />
      )}
    </div>
  );
}
