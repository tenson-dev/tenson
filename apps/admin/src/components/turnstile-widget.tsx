import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile";
import { usePreference } from "@ui-sdk/react/preferences";
import { useEffect, useRef, useState } from "react";

import { useAdminColorScheme } from "../lib/color-scheme";

interface TurnstileWidgetProps {
  siteKey: string;
  resetNonce: number;
  onTokenChange: (token: string) => void;
}

export function TurnstileWidget({ siteKey, resetNonce, onTokenChange }: TurnstileWidgetProps) {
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
        <Turnstile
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
