import { Add01Icon, Delete02Icon, Key01Icon, PencilEdit02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
} from "@simplewebauthn/browser";
import type { ApiComponents } from "@tenson/api-client";
import { validationMessage } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tenson/ui/components/card";
import { FieldLabel } from "@tenson/ui/components/field";
import { Input } from "@tenson/ui/components/input";
import { toast } from "@tenson/ui/components/toast";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { formValidation, useAdminForm, useDialogFormAction } from "../../form/admin-form";
import type { MfaFactorProps } from "../mfa-security-panel";
import { StepUpAuthDialog } from "../step-up-auth-dialog";

type PasskeyItem = ApiComponents["schemas"]["MfaPasskeyItem"];

const renameSchema = z.object({
  name: z.string().trim().min(1, validationMessage("validation.mfaFactorNameRequired")).max(80),
});

function RenamePasskeyDialog({ passkey, onClose }: { passkey: PasskeyItem; onClose: () => void }) {
  const t = useTranslations("account");
  const action = useDialogFormAction(onClose);
  const form = useAdminForm({
    defaultValues: { name: passkey.name },
    ...formValidation(renameSchema),
    onSubmit: async ({ value }) => {
      await action.run(
        (api) =>
          api.PATCH("/api/me/mfa/webauthn/{id}", {
            params: { path: { id: passkey.id } },
            body: renameSchema.parse(value),
          }),
        {
          fallbackError: t("mfaPasskeyRenameFailed"),
          successMessage: t("mfaPasskeyRenamedToast"),
          invalidateKeys: INVALIDATE_SCOPES.meMfa,
        },
      );
    },
  });
  return (
    <form.AppForm>
      <form.Dialog
        open
        onOpenChange={(open) => !open && onClose()}
        title={t("mfaPasskeyRename")}
        submitLabel={t("mfaSaveName")}
        submitPendingLabel={t("mfaWorking")}
        cancelLabel={t("mfaCancelSetup")}
      >
        <form.AppField name="name">
          {(field) => (
            <field.Text
              required
              id="mfa-rename-passkey"
              label={t("mfaPasskeyNameLabel")}
              maxLength={80}
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}

export function PasskeysCard({
  account,
  action,
  fromSetup,
  policyDisabled,
  onFactorEnrolled,
  passkeys,
}: MfaFactorProps & { passkeys: PasskeyItem[] }) {
  const t = useTranslations("account");
  const credentials = useTranslations("credentials");
  const formatDateTime = useAdminDateTime();
  const [passkeyName, setPasskeyName] = useState("");
  const [renameTarget, setRenameTarget] = useState<PasskeyItem | null>(null);

  const [stepUp, setStepUp] = useState<"register" | PasskeyItem | null>(null);
  const deleting = stepUp !== null && stepUp !== "register";
  async function confirm(confirmation: { currentPassword?: string }) {
    if (!stepUp) return;
    if (stepUp === "register") {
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
            setStepUp(null);
            await onFactorEnrolled(verified?.recoveryCodes ?? null);
          },
        },
      );
      return;
    }

    await action.run(
      (api) =>
        api.POST("/api/me/mfa/webauthn/{id}/delete", {
          params: { path: { id: stepUp.id } },
          body: confirmation,
        }),
      {
        fallbackError: t("mfaPasskeyDeleteFailed"),
        successMessage: t("mfaPasskeyDeletedToast"),
        invalidateKeys: INVALIDATE_SCOPES.meMfa,
        onSuccess: () => setStepUp(null),
      },
    );
  }
  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4 sm:flex-nowrap">
          <div className="flex min-w-0 flex-1 items-start gap-3 max-sm:basis-auto">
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
              className="shrink-0"
              disabled={action.pending}
              onClick={() => {
                setPasskeyName("");
                setStepUp("register");
              }}
              size="sm"
              type="button"
            >
              <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Add01Icon} />
              {t("mfaAddPasskey")}
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          {passkeys.length === 0 ? (
            <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
              {t("mfaPasskeyEmpty")}
            </div>
          ) : (
            <ul className="divide-y rounded-lg border">
              {passkeys.map((passkey) => (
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
                      aria-label={t("mfaPasskeyAction", {
                        action: t("mfaPasskeyRename"),
                        name: passkey.name,
                        id: passkey.id,
                      })}
                      disabled={action.pending}
                      onClick={() => setRenameTarget(passkey)}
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
                      aria-label={t("mfaPasskeyAction", {
                        action: t("mfaPasskeyDelete"),
                        name: passkey.name,
                        id: passkey.id,
                      })}
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={action.pending}
                      onClick={() => setStepUp(passkey)}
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

      {renameTarget && (
        <RenamePasskeyDialog passkey={renameTarget} onClose={() => setRenameTarget(null)} />
      )}
      <StepUpAuthDialog
        open={stepUp !== null}
        onOpenChange={(open) => !open && setStepUp(null)}
        title={t(deleting ? "mfaPasskeyDelete" : "mfaAddPasskey")}
        description={
          deleting
            ? t("mfaDeletePasskeyPrompt", { name: stepUp.name })
            : account.hasPassword
              ? t("mfaPasswordConfirmPrompt")
              : credentials("confirmIdentityChange")
        }
        confirmLabel={t(deleting ? "mfaConfirmPasskeyDelete" : "mfaConfirmAction")}
        cancelLabel={t("mfaCancelSetup")}
        destructive={deleting}
        pending={action.pending}
        account={account}
        fromSetup={fromSetup}
        confirmDisabled={stepUp === "register" && !passkeyName.trim()}
        extraFields={
          stepUp === "register" ? (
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
        onConfirm={confirm}
      />
    </>
  );
}
