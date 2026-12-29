import { Copy01Icon, SmartPhone01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tenson/ui/components/card";
import { FieldLabel, FieldTitle } from "@tenson/ui/components/field";
import { Input } from "@tenson/ui/components/input";
import QRCode from "qrcode";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import type { MfaFactorProps } from "../mfa-security-panel";
import { StepUpAuthDialog } from "../step-up-auth-dialog";

interface PendingTotpSetup {
  secret: string;
  qrDataUrl: string | null;
}

export function TotpCard({
  account,
  action,
  fromSetup,
  policyDisabled,
  onFactorEnrolled,
  enabled,
  copyText,
}: MfaFactorProps & {
  enabled: boolean;
  copyText: (text: string) => Promise<void>;
}) {
  const t = useTranslations("account");
  const credentials = useTranslations("credentials");
  const [pendingTotp, setPendingTotp] = useState<PendingTotpSetup | null>(null);
  const [totpCode, setTotpCode] = useState("");

  const [stepUp, setStepUp] = useState<"setup" | "disable" | null>(null);
  const disabling = stepUp === "disable";
  async function confirm(confirmation: { currentPassword?: string }) {
    if (!stepUp) return;
    if (stepUp === "setup") {
      await action.run((api) => api.POST("/api/me/mfa/totp/setup", { body: confirmation }), {
        fallbackError: t("mfaTotpSetupFailed"),
        onSuccess: async (setup) => {
          if (!setup) return;
          const qrDataUrl = await QRCode.toDataURL(setup.otpauthUri, {
            width: 192,
            margin: 2,
          }).catch(() => null);
          setStepUp(null);
          setPendingTotp({ secret: setup.secret, qrDataUrl });
          setTotpCode("");
        },
      });
      return;
    }

    await action.run((api) => api.POST("/api/me/mfa/totp/disable", { body: confirmation }), {
      fallbackError: t("mfaTotpDisableFailed"),
      successMessage: t("mfaTotpDisabledToast"),
      invalidateKeys: INVALIDATE_SCOPES.meMfa,
      onSuccess: () => setStepUp(null),
    });
  }
  const handleVerifyTotp = async () => {
    await action.run(
      (api) => api.POST("/api/me/mfa/totp/verify", { body: { code: totpCode.trim() } }),
      {
        fallbackError: t("mfaTotpVerifyFailed"),
        successMessage: t("mfaTotpEnabledToast"),
        invalidateKeys: INVALIDATE_SCOPES.meMfa,
        onSuccess: async (result) => {
          setPendingTotp(null);
          setTotpCode("");
          await onFactorEnrolled(result?.recoveryCodes ?? null);
        },
      },
    );
  };

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4 sm:flex-nowrap">
          <div className="flex min-w-0 flex-1 items-start gap-3 max-sm:basis-auto">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
              <HugeiconsIcon aria-hidden="true" className="size-4" icon={SmartPhone01Icon} />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>{t("mfaTotpTitle")}</CardTitle>
                <DictBadge variant={enabled ? "success" : "secondary"}>
                  {enabled ? t("mfaEnabled") : t("mfaNotEnabled")}
                </DictBadge>
              </div>
              <CardDescription>{t("mfaTotpDescription")}</CardDescription>
            </div>
          </div>
          {!policyDisabled && !pendingTotp ? (
            enabled ? (
              <Button
                className="shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={action.pending}
                onClick={() => setStepUp("disable")}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("mfaDisableTotp")}
              </Button>
            ) : (
              <Button
                className="shrink-0"
                disabled={action.pending}
                onClick={() => setStepUp("setup")}
                size="sm"
                type="button"
              >
                {t("mfaSetupTotp")}
              </Button>
            )
          ) : null}
        </CardHeader>

        {pendingTotp ? (
          <CardContent className="space-y-5 border-t pt-5">
            <div className="space-y-3">
              <div className="flex items-center gap-2.5 text-sm font-medium">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                  1
                </span>
                <span>{t("mfaTotpStep1")}</span>
              </div>
              <p className="ps-7 text-xs text-muted-foreground">{t("mfaScanQrHint")}</p>
              <div
                className="flex flex-col gap-4 ps-7 sm:flex-row sm:items-center"
                data-agent-hidden
              >
                {pendingTotp.qrDataUrl ? (
                  <img
                    alt={t("mfaTotpTitle")}
                    className="size-44 shrink-0 rounded-xl border bg-white p-2 shadow-xs"
                    src={pendingTotp.qrDataUrl}
                  />
                ) : null}
                <div className="min-w-0 space-y-2">
                  <FieldTitle id="mfa-manual-secret">{t("mfaManualSecret")}</FieldTitle>
                  <div className="flex flex-wrap items-center gap-2">
                    <code
                      aria-labelledby="mfa-manual-secret"
                      className="rounded-md border bg-muted/40 px-2.5 py-1.5 font-mono text-xs break-all select-all"
                    >
                      {pendingTotp.secret}
                    </code>
                    <Button
                      onClick={() => void copyText(pendingTotp.secret)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Copy01Icon} />
                      {t("mfaCopySecret")}
                    </Button>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-3 border-t pt-4">
              <div className="flex items-center gap-2.5 text-sm font-medium">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                  2
                </span>
                <span>{t("mfaTotpStep2")}</span>
              </div>
              <form
                className="flex flex-wrap items-end gap-3 ps-7"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleVerifyTotp();
                }}
              >
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="mfa-setup-totp-code" required>
                    {t("mfaVerifyCodeLabel")}
                  </FieldLabel>
                  <Input
                    autoComplete="one-time-code"
                    className="w-48 font-mono tracking-widest"
                    disabled={action.pending}
                    id="mfa-setup-totp-code"
                    inputMode="numeric"
                    maxLength={12}
                    onChange={(event) => setTotpCode(event.target.value)}
                    placeholder={t("mfaVerifyCodePlaceholder")}
                    required
                    value={totpCode}
                  />
                </div>
                <Button disabled={action.pending || totpCode.trim().length < 6} type="submit">
                  {action.pending ? t("mfaWorking") : t("mfaVerifyAndEnable")}
                </Button>
                <Button
                  disabled={action.pending}
                  onClick={() => {
                    setPendingTotp(null);
                    setTotpCode("");
                  }}
                  type="button"
                  variant="ghost"
                >
                  {t("mfaCancelSetup")}
                </Button>
              </form>
            </div>
          </CardContent>
        ) : null}
      </Card>

      <StepUpAuthDialog
        open={stepUp !== null}
        onOpenChange={(open) => !open && setStepUp(null)}
        title={t(disabling ? "mfaDisableTotp" : "mfaSetupTotp")}
        description={
          disabling
            ? t("mfaDisableTotpPrompt")
            : account.hasPassword
              ? t("mfaPasswordConfirmPrompt")
              : credentials("confirmIdentityChange")
        }
        confirmLabel={t(disabling ? "mfaConfirmDisableTotp" : "mfaConfirmAction")}
        cancelLabel={t("mfaCancelSetup")}
        destructive={disabling}
        pending={action.pending}
        account={account}
        fromSetup={fromSetup}
        onConfirm={confirm}
      />
    </>
  );
}
