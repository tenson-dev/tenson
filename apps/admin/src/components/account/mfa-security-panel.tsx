import {
  Add01Icon,
  Copy01Icon,
  Delete02Icon,
  Key01Icon,
  PencilEdit02Icon,
  ShieldKeyIcon,
  SmartPhone01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
} from "@simplewebauthn/browser";
import { useQuery } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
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
import { FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { toast } from "@workspace/ui/components/toast";
import QRCode from "qrcode";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { QueryErrorAlert } from "../query-error-alert";
import { useIdentityAccount } from "./external-identities";
import { StepUpAuthDialog } from "./step-up-auth-dialog";

type PasskeyItem = ApiComponents["schemas"]["MfaPasskeyItem"];

type StepUpModalState =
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
  const credentials = useTranslations("credentials");
  const formatDateTime = useAdminDateTime();
  const action = useApiAction();
  const identityQuery = useIdentityAccount(!readOnly);

  const statusQuery = useQuery({
    ...$api.queryOptions("get", "/api/me/mfa"),
    enabled: !readOnly,
  });

  const [stepUpModal, setStepUpModal] = useState<StepUpModalState>(null);
  const [passkeyName, setPasskeyName] = useState("");
  const [pendingTotp, setPendingTotp] = useState<PendingTotpSetup | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [renameTarget, setRenameTarget] = useState<PasskeyItem | null>(null);
  const [renameValue, setRenameValue] = useState("");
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

  const openStepUpModal = (next: StepUpModalState) => {
    setPasskeyName("");
    setStepUpModal(next);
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

  const handleStepUpConfirmed = async (confirmation: { currentPassword?: string }) => {
    const modal = stepUpModal;
    if (!modal) return;

    if (modal.kind === "totp-setup") {
      await action.run((api) => api.POST("/api/me/mfa/totp/setup", { body: confirmation }), {
        fallbackError: t("mfaTotpSetupFailed"),
        onSuccess: async (setup) => {
          if (!setup) return;
          const qrDataUrl = await QRCode.toDataURL(setup.otpauthUri, {
            width: 192,
            margin: 2,
          }).catch(() => null);
          setStepUpModal(null);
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
        onSuccess: () => setStepUpModal(null),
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
            setStepUpModal(null);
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
          onSuccess: () => setStepUpModal(null),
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
            setStepUpModal(null);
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

  const stepUpCopy = (() => {
    const fallbackPrompt = identity.hasPassword
      ? t("mfaPasswordConfirmPrompt")
      : credentials("confirmIdentityChange");
    switch (stepUpModal?.kind) {
      case "totp-setup":
        return {
          title: t("mfaSetupTotp"),
          description: fallbackPrompt,
          confirmLabel: t("mfaConfirmAction"),
          destructive: false,
        };
      case "totp-disable":
        return {
          title: t("mfaDisableTotp"),
          description: t("mfaDisableTotpPrompt"),
          confirmLabel: t("mfaDisableTotp"),
          destructive: true,
        };
      case "passkey-register":
        return {
          title: t("mfaAddPasskey"),
          description: fallbackPrompt,
          confirmLabel: t("mfaConfirmAction"),
          destructive: false,
        };
      case "passkey-delete":
        return {
          title: t("mfaPasskeyDelete"),
          description: t("mfaDeletePasskeyPrompt", { name: stepUpModal.passkey.name }),
          confirmLabel: t("mfaPasskeyDelete"),
          destructive: true,
        };
      case "recovery-regenerate":
        return {
          title: t("mfaRecoveryRegenerate"),
          description: t("mfaRegenerateRecoveryPrompt"),
          confirmLabel: t("mfaRecoveryRegenerate"),
          destructive: false,
        };
      default:
        return {
          title: t("mfa"),
          description: fallbackPrompt,
          confirmLabel: t("mfaConfirmAction"),
          destructive: false,
        };
    }
  })();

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

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
              <HugeiconsIcon aria-hidden="true" className="size-4" icon={SmartPhone01Icon} />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>{t("mfaTotpTitle")}</CardTitle>
                <DictBadge variant={status.totp.enabled ? "success" : "secondary"}>
                  {status.totp.enabled ? t("mfaEnabled") : t("mfaNotEnabled")}
                </DictBadge>
              </div>
              <CardDescription>{t("mfaTotpDescription")}</CardDescription>
            </div>
          </div>
          {!policyDisabled && !pendingTotp ? (
            status.totp.enabled ? (
              <Button
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={action.pending}
                onClick={() => openStepUpModal({ kind: "totp-disable" })}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("mfaDisableTotp")}
              </Button>
            ) : (
              <Button
                disabled={action.pending}
                onClick={() => openStepUpModal({ kind: "totp-setup" })}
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
              <div className="flex flex-col gap-4 ps-7 sm:flex-row sm:items-center">
                {pendingTotp.qrDataUrl ? (
                  <img
                    alt={t("mfaTotpTitle")}
                    className="size-44 shrink-0 rounded-xl border bg-white p-2 shadow-xs"
                    src={pendingTotp.qrDataUrl}
                  />
                ) : null}
                <div className="min-w-0 space-y-2">
                  <FieldLabel>{t("mfaManualSecret")}</FieldLabel>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="rounded-md border bg-muted/40 px-2.5 py-1.5 font-mono text-xs break-all select-all">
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

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
              <HugeiconsIcon aria-hidden="true" className="size-4" icon={Key01Icon} />
            </div>
            <div className="min-w-0 space-y-1">
              <CardTitle>{t("mfaPasskeysTitle")}</CardTitle>
              <CardDescription>{t("mfaPasskeysDescription")}</CardDescription>
            </div>
          </div>
          {!policyDisabled ? (
            <Button
              disabled={action.pending}
              onClick={() => openStepUpModal({ kind: "passkey-register" })}
              size="sm"
              type="button"
            >
              <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Add01Icon} />
              {t("mfaAddPasskey")}
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          {status.passkeys.length === 0 ? (
            <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
              {t("mfaPasskeyEmpty")}
            </div>
          ) : (
            <ul className="divide-y rounded-lg border">
              {status.passkeys.map((passkey) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  key={passkey.id}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-medium wrap-anywhere">{passkey.name}</div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {passkey.lastUsedAt
                        ? t("mfaPasskeyLastUsed", { date: formatDateTime(passkey.lastUsedAt) })
                        : t("mfaPasskeyNeverUsed")}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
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
                      <HugeiconsIcon
                        aria-hidden="true"
                        className="size-3.5"
                        icon={PencilEdit02Icon}
                      />
                      {t("mfaPasskeyRename")}
                    </Button>
                    <Button
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={action.pending}
                      onClick={() => openStepUpModal({ kind: "passkey-delete", passkey })}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Delete02Icon} />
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
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
                <HugeiconsIcon aria-hidden="true" className="size-4" icon={ShieldKeyIcon} />
              </div>
              <div className="min-w-0 space-y-1">
                <CardTitle>{t("mfaRecoveryTitle")}</CardTitle>
                <CardDescription>{t("mfaRecoveryDescription")}</CardDescription>
              </div>
            </div>
            <Button
              disabled={action.pending}
              onClick={() => openStepUpModal({ kind: "recovery-regenerate" })}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("mfaRecoveryRegenerate")}
            </Button>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-4 py-3">
              <span className="text-sm font-medium tabular-nums">
                {t("mfaRecoveryRemaining", { count: status.recoveryCodesRemaining })}
              </span>
              <DictBadge variant={status.recoveryCodesRemaining <= 2 ? "warning" : "success"}>
                {status.recoveryCodesRemaining}
              </DictBadge>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <StepUpAuthDialog
        open={stepUpModal !== null}
        onOpenChange={(open) => !open && setStepUpModal(null)}
        title={stepUpCopy.title}
        description={stepUpCopy.description}
        confirmLabel={stepUpCopy.confirmLabel}
        cancelLabel={t("mfaCancelSetup")}
        destructive={stepUpCopy.destructive}
        pending={action.pending}
        confirmDisabled={stepUpModal?.kind === "passkey-register" && !passkeyName.trim()}
        account={identity}
        fromSetup={Boolean(onEnrolled)}
        extraFields={
          stepUpModal?.kind === "passkey-register" ? (
            <div className="space-y-1.5">
              <FieldLabel htmlFor="mfa-passkey-name" required>
                {t("mfaPasskeyNameLabel")}
              </FieldLabel>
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
          ) : null
        }
        onConfirm={handleStepUpConfirmed}
      />

      <Dialog open={renameTarget !== null} onOpenChange={(open) => !open && setRenameTarget(null)}>
        <DialogContent className="flex max-h-dvh flex-col">
          <DialogHeader>
            <DialogTitle>{t("mfaPasskeyRename")}</DialogTitle>
          </DialogHeader>
          <form
            className="grid min-h-0 min-w-0 gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleRenameSubmit();
            }}
          >
            <ScrollArea className="-m-1 min-h-0">
              <div className="space-y-1.5 p-1">
                <FieldLabel htmlFor="mfa-rename-passkey" required>
                  {t("mfaPasskeyNameLabel")}
                </FieldLabel>
                <Input
                  disabled={action.pending}
                  id="mfa-rename-passkey"
                  maxLength={80}
                  onChange={(event) => setRenameValue(event.target.value)}
                  required
                  value={renameValue}
                />
              </div>
            </ScrollArea>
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
        <DialogContent className="flex max-h-dvh flex-col">
          <DialogHeader>
            <DialogTitle>{t("mfaRecoveryOnceTitle")}</DialogTitle>
            <DialogDescription>{t("mfaRecoveryOnceNotice")}</DialogDescription>
          </DialogHeader>
          <ScrollArea className="min-h-0">
            {revealedCodes ? (
              <div className="grid grid-cols-2 gap-2 rounded-lg border bg-muted/30 p-3.5 font-mono text-sm">
                {revealedCodes.map((code) => (
                  <div className="rounded bg-background/80 py-1 text-center select-all" key={code}>
                    {code}
                  </div>
                ))}
              </div>
            ) : null}
          </ScrollArea>
          <DialogFooter>
            {revealedCodes ? (
              <Button
                onClick={() => void copyText(revealedCodes.join("\n"))}
                type="button"
                variant="outline"
              >
                <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Copy01Icon} />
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
