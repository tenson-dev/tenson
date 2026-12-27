import { useQuery } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Card, CardContent, CardHeader } from "@tenson/ui/components/card";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { toast } from "@tenson/ui/components/toast";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api/api-action";
import { $api } from "../../lib/api/client";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { useIdentityAccount } from "./external-identities";
import { PasskeysCard } from "./mfa/passkeys-card";
import { RecoveryCodesCard } from "./mfa/recovery-codes-card";
import { TotpCard } from "./mfa/totp-card";

export interface MfaFactorProps {
  account: ApiComponents["schemas"]["AccountIdentities"];
  action: ReturnType<typeof useApiAction>;
  fromSetup: boolean;
  policyDisabled: boolean;
  onFactorEnrolled: (codes: string[] | null) => Promise<void>;
}

export function MfaSecurityPanel({
  readOnly,
  onEnrolled,
}: {
  readOnly: boolean;
  onEnrolled?: () => void | Promise<void>;
}) {
  const t = useTranslations("account");
  const system = useTranslations("system");
  const action = useApiAction();
  const identityQuery = useIdentityAccount(!readOnly);

  const statusQuery = useQuery({
    ...$api.queryOptions("get", "/api/me/mfa"),
    enabled: !readOnly,
  });

  const [revealedCodes, setRevealedCodes] = useState<string[] | null>(null);
  const [pendingEnrollmentCallback, setPendingEnrollmentCallback] = useState(false);

  if (readOnly) {
    return (
      <Alert>
        <AlertDescription>{t("mfaImpersonationBlocked")}</AlertDescription>
      </Alert>
    );
  }

  if (statusQuery.isPending || identityQuery.isPending) {
    return (
      <div className="space-y-5" aria-busy="true" aria-label={t("mfaLoading")}>
        <Card>
          <CardHeader>
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-4 w-72" />
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <Skeleton className="h-5 w-44" />
            <Skeleton className="h-4 w-64" />
          </CardHeader>
          <CardContent>
            <Skeleton className="h-12 w-full rounded-lg" />
          </CardContent>
        </Card>
      </div>
    );
  }

  if (statusQuery.isError || identityQuery.isError) {
    return (
      <QueryErrorAlert
        message={t("mfaLoadFailed")}
        onRetry={() => {
          void statusQuery.refetch();
          void identityQuery.refetch();
        }}
      />
    );
  }

  const status = statusQuery.data;
  const identity = identityQuery.data;

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("mfaCopied"));
    } catch {
      toast.error(system("dictionaries.copyFailed"));
    }
  };

  const handleFactorEnrolled = async (recoveryCodes: string[] | null) => {
    if (recoveryCodes && recoveryCodes.length > 0) {
      setRevealedCodes(recoveryCodes);
      if (onEnrolled) setPendingEnrollmentCallback(true);
      return;
    }
    await onEnrolled?.();
  };

  const policyDisabled = status.policy === "off";

  const factorProps = {
    account: identity,
    action,
    fromSetup: Boolean(onEnrolled),
    policyDisabled,
    onFactorEnrolled: handleFactorEnrolled,
  };
  function closeRecoveryCodes() {
    setRevealedCodes(null);
    // 首次绑定后可能立即跳转，需等用户关闭一次性恢复码弹窗。
    if (pendingEnrollmentCallback) {
      setPendingEnrollmentCallback(false);
      void onEnrolled?.();
    }
  }
  return (
    <div className="space-y-5">
      {policyDisabled ? (
        <Alert>
          <AlertDescription>{t("mfaDisabledByPolicy")}</AlertDescription>
        </Alert>
      ) : null}

      {status.mfaRequired && !status.mfaEnabled ? (
        <Alert variant="destructive">
          <AlertDescription>{t("mfaRequiredBanner")}</AlertDescription>
        </Alert>
      ) : null}

      <TotpCard {...factorProps} enabled={status.totp.enabled} copyText={copyText} />
      <PasskeysCard {...factorProps} passkeys={status.passkeys} />
      <RecoveryCodesCard
        account={identity}
        action={action}
        fromSetup={Boolean(onEnrolled)}
        enabled={status.mfaEnabled}
        remaining={status.recoveryCodesRemaining}
        revealedCodes={revealedCodes}
        onReveal={setRevealedCodes}
        onClose={closeRecoveryCodes}
        copyText={copyText}
      />
    </div>
  );
}
