import {
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
} from "@simplewebauthn/browser";
import { useQuery } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import { toast } from "@workspace/ui/components/toast";
import QRCode from "qrcode";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { QueryErrorAlert } from "../query-error-alert";
import { SsoReauthentication, useIdentityAccount } from "./external-identities";

type PasskeyItem = ApiComponents["schemas"]["MfaPasskeyItem"];

type PasswordModalState =
  | { kind: "totp-setup" }
  | { kind: "totp-disable" }
  | { kind: "passkey-register" }
  | { kind: "passkey-delete"; passkey: PasskeyItem }
  | { kind: "recovery-regenerate" }
  | null;

interface PendingTotpSetup {
  secret: string;
  otpauthUri: string;
  qrDataUrl: string | null;
}

export function MfaSecurityPanel({
  readOnly,
  onEnrolled,
}: {
  readOnly: boolean;
  onEnrolled?: () => void | Promise<void>;
}) {
  const t = useTranslations("account");
  const formatDateTime = useAdminDateTime();
  const action = useApiAction();
  const credentials = useTranslations("credentials");
  const identityQuery = useIdentityAccount(!readOnly);

  const statusQuery = useQuery({
    ...$api.queryOptions("get", "/api/me/mfa"),
    enabled: !readOnly,
  });

  const [passwordModal, setPasswordModal] = useState<PasswordModalState>(null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [passkeyName, setPasskeyName] = useState("");
  const [pendingTotp, setPendingTotp] = useState<PendingTotpSetup | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [renameTarget, setRenameTarget] = useState<PasskeyItem | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [revealedCodes, setRevealedCodes] = useState<string[] | null>(null);
  const [pendingEnrollmentCallback, setPendingEnrollmentCallback] = useState(false);

  if (readOnly) {
    return (
      <Alert className="max-w-2xl">
        <AlertDescription>{t("mfaImpersonationBlocked")}</AlertDescription>
      </Alert>
    );
  }

  if (statusQuery.isPending || identityQuery.isPending) {
    return <p className="text-sm text-muted-foreground">{t("mfaLoading")}</p>;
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
  const hasPassword = identity.hasPassword;

  const openPasswordModal = (next: PasswordModalState) => {
    setPasswordModal(next);
    setCurrentPassword("");
    setPasskeyName("");
  };

  const copyText = async (text: string) => {
    await navigator.clipboard.writeText(text);
    toast.success(t("mfaCopied"));
  };

  const handleFactorEnrolled = async (recoveryCodes: string[] | null) => {
    if (recoveryCodes && recoveryCodes.length > 0) {
      setRevealedCodes(recoveryCodes);
      if (onEnrolled) setPendingEnrollmentCallback(true);
      return;
    }
    await onEnrolled?.();
  };

  const handlePasswordConfirmed = async () => {
    if (!passwordModal || (hasPassword && !currentPassword)) return;
    const confirmation = hasPassword ? { currentPassword } : {};
    const modal = passwordModal;

    if (modal.kind === "totp-setup") {
      await action.run((api) => api.POST("/api/me/mfa/totp/setup", { body: confirmation }), {
        fallbackError: t("mfaTotpSetupFailed"),
        onSuccess: async (setup) => {
          if (!setup) return;
          const qrDataUrl = await QRCode.toDataURL(setup.otpauthUri, {
            width: 192,
            margin: 2,
          }).catch(() => null);
          setPasswordModal(null);
          setCurrentPassword("");
          setPendingTotp({ secret: setup.secret, otpauthUri: setup.otpauthUri, qrDataUrl });
          setTotpCode("");
        },
      });
      return;
    }

    if (modal.kind === "totp-disable") {
      await action.run((api) => api.POST("/api/me/mfa/totp/disable", { body: confirmation }), {
        fallbackError: t("mfaTotpDisableFailed"),
        successMessage: t("mfaTotpDisabledToast"),
        invalidateKeys: INVALIDATE_SCOPES.meMfa,
        onSuccess: () => setPasswordModal(null),
      });
      return;
    }

    if (modal.kind === "passkey-register") {
      const trimmedName = passkeyName.trim();
      if (!trimmedName) return;
      let started: ApiComponents["schemas"]["PasskeyRegistrationOptionsResponse"] | undefined;
      const startedOk = await action.run(
        (api) => api.POST("/api/me/mfa/webauthn/register/options", { body: confirmation }),
        {
          fallbackError: t("mfaPasskeyRegisterFailed"),
          onSuccess: (data) => {
            started = data;
          },
        },
      );
      if (!startedOk || !started) return;

      let attestation;
      try {
        attestation = await startRegistration({
          optionsJSON: started.options as unknown as PublicKeyCredentialCreationOptionsJSON,
        });
      } catch {
        toast.error(t("mfaPasskeyRegisterFailed"));
        return;
      }

      const challengeId = started.challengeId;
      await action.run(
        (api) =>
          api.POST("/api/me/mfa/webauthn/register/verify", {
            body: {
              challengeId,
              name: trimmedName,
              response: attestation as unknown as Record<string, unknown>,
            },
          }),
        {
          fallbackError: t("mfaPasskeyRegisterFailed"),
          successMessage: t("mfaPasskeyRegisteredToast"),
          invalidateKeys: INVALIDATE_SCOPES.meMfa,
          onSuccess: async (verified) => {
            setPasswordModal(null);
            await handleFactorEnrolled(verified?.recoveryCodes ?? null);
          },
        },
      );
      return;
    }

    if (modal.kind === "passkey-delete") {
      await action.run(
        (api) =>
          api.POST("/api/me/mfa/webauthn/{id}/delete", {
            params: { path: { id: modal.passkey.id } },
            body: confirmation,
          }),
        {
          fallbackError: t("mfaPasskeyDeleteFailed"),
          successMessage: t("mfaPasskeyDeletedToast"),
          invalidateKeys: INVALIDATE_SCOPES.meMfa,
          onSuccess: () => setPasswordModal(null),
        },
      );
      return;
    }

    if (modal.kind === "recovery-regenerate") {
      await action.run(
        (api) => api.POST("/api/me/mfa/recovery-codes/regenerate", { body: confirmation }),
        {
          fallbackError: t("mfaRecoveryRegenerateFailed"),
          successMessage: t("mfaRecoveryRegeneratedToast"),
          invalidateKeys: INVALIDATE_SCOPES.meMfa,
          onSuccess: (regenerated) => {
            setPasswordModal(null);
            if (regenerated) setRevealedCodes(regenerated.recoveryCodes);
          },
        },
      );
    }
  };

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
          await handleFactorEnrolled(result?.recoveryCodes ?? null);
        },
      },
    );
  };

  const handleRenameSubmit = async () => {
    if (!renameTarget || !renameValue.trim()) return;
    const updated = await action.run(
      (api) =>
        api.PATCH("/api/me/mfa/webauthn/{id}", {
          params: { path: { id: renameTarget.id } },
          body: { name: renameValue.trim() },
        }),
      {
        fallbackError: t("mfaPasskeyRenameFailed"),
        successMessage: t("mfaPasskeyRenamedToast"),
        invalidateKeys: INVALIDATE_SCOPES.meMfa,
      },
    );
    if (updated) setRenameTarget(null);
  };

  const policyDisabled = status.policy === "off";

  return (
    <div className="max-w-2xl space-y-5">
      {policyDisabled ? (
        <Alert>
          <AlertDescription>{t("mfaDisabledByPolicy")}</AlertDescription>
        </Alert>
      ) : null}

      {status.mfaRequired && !status.mfaEnabled ? (
        <Alert>
          <AlertDescription>{t("mfaRequiredBanner")}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <CardTitle>{t("mfaTotpTitle")}</CardTitle>
              <Badge variant={status.totp.enabled ? "default" : "outline"}>
                {status.totp.enabled ? t("mfaEnabled") : t("mfaNotEnabled")}
              </Badge>
            </div>
            <CardDescription>{t("mfaTotpDescription")}</CardDescription>
          </div>
          {!policyDisabled && !pendingTotp ? (
            status.totp.enabled ? (
              <Button
                disabled={action.pending}
                onClick={() => openPasswordModal({ kind: "totp-disable" })}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("mfaDisableTotp")}
              </Button>
            ) : (
              <Button
                disabled={action.pending}
                onClick={() => openPasswordModal({ kind: "totp-setup" })}
                size="sm"
                type="button"
              >
                {t("mfaSetupTotp")}
              </Button>
            )
          ) : null}
        </CardHeader>

        {pendingTotp ? (
          <CardContent className="space-y-4 border-t pt-4">
            <p className="text-sm text-muted-foreground">{t("mfaScanQrHint")}</p>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
              {pendingTotp.qrDataUrl ? (
                <img
                  alt={t("mfaTotpTitle")}
                  className="size-48 rounded-lg border bg-white p-2"
                  src={pendingTotp.qrDataUrl}
                />
              ) : null}
              <div className="space-y-2">
                <Label>{t("mfaManualSecret")}</Label>
                <div className="flex items-center gap-2">
                  <code className="rounded-md border bg-muted/40 px-2.5 py-1.5 font-mono text-xs break-all">
                    {pendingTotp.secret}
                  </code>
                  <Button
                    onClick={() => void copyText(pendingTotp.secret)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {t("mfaCopySecret")}
                  </Button>
                </div>
              </div>
            </div>

            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void handleVerifyTotp();
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="mfa-setup-totp-code">{t("mfaVerifyCodeLabel")}</Label>
                <Input
                  autoComplete="one-time-code"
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
          </CardContent>
        ) : null}
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div className="space-y-1">
            <CardTitle>{t("mfaPasskeysTitle")}</CardTitle>
            <CardDescription>{t("mfaPasskeysDescription")}</CardDescription>
          </div>
          {!policyDisabled ? (
            <Button
              disabled={action.pending}
              onClick={() => openPasswordModal({ kind: "passkey-register" })}
              size="sm"
              type="button"
            >
              {t("mfaAddPasskey")}
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          {status.passkeys.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("mfaPasskeyEmpty")}</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {status.passkeys.map((passkey) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  key={passkey.id}
                >
                  <div className="space-y-0.5">
                    <div className="font-medium">{passkey.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {passkey.lastUsedAt
                        ? t("mfaPasskeyLastUsed", { date: formatDateTime(passkey.lastUsedAt) })
                        : t("mfaPasskeyNeverUsed")}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      disabled={action.pending}
                      onClick={() => {
                        setRenameTarget(passkey);
                        setRenameValue(passkey.name);
                      }}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      {t("mfaPasskeyRename")}
                    </Button>
                    <Button
                      disabled={action.pending}
                      onClick={() => openPasswordModal({ kind: "passkey-delete", passkey })}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      {t("mfaPasskeyDelete")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {status.mfaEnabled ? (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div className="space-y-1">
              <CardTitle>{t("mfaRecoveryTitle")}</CardTitle>
              <CardDescription>{t("mfaRecoveryDescription")}</CardDescription>
            </div>
            <Button
              disabled={action.pending}
              onClick={() => openPasswordModal({ kind: "recovery-regenerate" })}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("mfaRecoveryRegenerate")}
            </Button>
          </CardHeader>
          <CardContent>
            <p className="text-sm font-medium">
              {t("mfaRecoveryRemaining", { count: status.recoveryCodesRemaining })}
            </p>
          </CardContent>
        </Card>
      ) : null}

      <Dialog
        open={passwordModal !== null}
        onOpenChange={(open) => !open && setPasswordModal(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("mfa")}</DialogTitle>
            <DialogDescription>
              {hasPassword ? t("mfaPasswordConfirmPrompt") : credentials("confirmIdentityChange")}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handlePasswordConfirmed();
            }}
          >
            {passwordModal?.kind === "passkey-register" ? (
              <div className="space-y-1.5">
                <Label htmlFor="mfa-passkey-name">{t("mfaPasskeyNameLabel")}</Label>
                <Input
                  disabled={action.pending}
                  id="mfa-passkey-name"
                  maxLength={80}
                  onChange={(event) => setPasskeyName(event.target.value)}
                  placeholder={t("mfaPasskeyNamePlaceholder")}
                  required
                  value={passkeyName}
                />
              </div>
            ) : null}
            {hasPassword ? (
              <div className="space-y-1.5">
                <Label htmlFor="mfa-confirm-password">{t("currentPassword")}</Label>
                <Input
                  autoComplete="current-password"
                  disabled={action.pending}
                  id="mfa-confirm-password"
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  placeholder={t("mfaCurrentPasswordRequired")}
                  required
                  type="password"
                  value={currentPassword}
                />
              </div>
            ) : (
              <SsoReauthentication account={identity} fromSetup={Boolean(onEnrolled)} />
            )}
            <DialogFooter>
              <Button
                disabled={action.pending}
                onClick={() => setPasswordModal(null)}
                type="button"
                variant="outline"
              >
                {t("mfaCancelSetup")}
              </Button>
              <Button
                disabled={
                  action.pending ||
                  (hasPassword ? !currentPassword : !identity.recentSso) ||
                  (passwordModal?.kind === "passkey-register" && !passkeyName.trim())
                }
                type="submit"
              >
                {action.pending ? t("mfaWorking") : t("mfaConfirmAction")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={renameTarget !== null} onOpenChange={(open) => !open && setRenameTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("mfaPasskeyRename")}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleRenameSubmit();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="mfa-rename-passkey">{t("mfaPasskeyNameLabel")}</Label>
              <Input
                disabled={action.pending}
                id="mfa-rename-passkey"
                maxLength={80}
                onChange={(event) => setRenameValue(event.target.value)}
                required
                value={renameValue}
              />
            </div>
            <DialogFooter>
              <Button
                disabled={action.pending}
                onClick={() => setRenameTarget(null)}
                type="button"
                variant="outline"
              >
                {t("mfaCancelSetup")}
              </Button>
              <Button disabled={action.pending || !renameValue.trim()} type="submit">
                {action.pending ? t("mfaWorking") : t("mfaSaveName")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={revealedCodes !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRevealedCodes(null);
            if (pendingEnrollmentCallback) {
              setPendingEnrollmentCallback(false);
              void onEnrolled?.();
            }
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("mfaRecoveryOnceTitle")}</DialogTitle>
            <DialogDescription>{t("mfaRecoveryOnceNotice")}</DialogDescription>
          </DialogHeader>
          {revealedCodes ? (
            <div className="grid grid-cols-2 gap-2 rounded-lg border bg-muted/30 p-3 font-mono text-sm">
              {revealedCodes.map((code) => (
                <div className="text-center" key={code}>
                  {code}
                </div>
              ))}
            </div>
          ) : null}
          <DialogFooter>
            {revealedCodes ? (
              <Button
                onClick={() => void copyText(revealedCodes.join("\n"))}
                type="button"
                variant="outline"
              >
                {t("mfaCopyAllCodes")}
              </Button>
            ) : null}
            <Button
              onClick={() => {
                setRevealedCodes(null);
                if (pendingEnrollmentCallback) {
                  setPendingEnrollmentCallback(false);
                  void onEnrolled?.();
                }
              }}
              type="button"
            >
              {t("mfaSavedCodesConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
