import type { ApiComponents } from "@tenson/api-client";
import { Button } from "@tenson/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tenson/ui/components/dialog";
import { FieldLabel } from "@tenson/ui/components/field";
import { PasswordInput } from "@tenson/ui/components/password-input";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { type ReactNode, useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api/api-action";

type IdentityAccount = ApiComponents["schemas"]["AccountIdentities"];

export function SsoReauthentication({
  account,
  fromSetup,
}: {
  account: IdentityAccount;
  fromSetup: boolean;
}) {
  const t = useTranslations("credentials");
  const action = useApiAction();
  const providers = account.providers.filter(({ id }) =>
    account.identities.some((identity) => identity.provider === id && identity.enabled),
  );

  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
      <p className="text-xs text-muted-foreground">
        {account.recentSso ? t("ssoReauthVerified") : t("ssoReauthRequired")}
      </p>
      {providers.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {providers.map(({ id, name }) => (
            <Button
              key={id}
              type="button"
              size="sm"
              variant="outline"
              disabled={action.pending}
              onClick={() =>
                void action.run(
                  (api) =>
                    api.POST("/api/me/identities/{provider}/reauthenticate", {
                      params: { path: { provider: id } },
                      body: { fromSetup },
                    }),
                  {
                    fallbackError: t("changeFailed"),
                    onSuccess: (data) => {
                      if (data) window.location.assign(data.authorizationUrl);
                    },
                  },
                )
              }
            >
              {t("verifyWith", { name })}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

interface StepUpAuthDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  pendingLabel?: string;
  destructive?: boolean;
  pending: boolean;
  confirmDisabled?: boolean;
  account: IdentityAccount;
  fromSetup?: boolean;
  extraFields?: ReactNode;
  onConfirm: (payload: { currentPassword?: string }) => Promise<void> | void;
}

function StepUpAuthDialogBody({
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  pendingLabel,
  destructive = false,
  pending,
  confirmDisabled = false,
  account,
  fromSetup = false,
  extraFields,
  onConfirm,
}: Omit<StepUpAuthDialogProps, "open">) {
  const accountT = useTranslations("account");
  const [currentPassword, setCurrentPassword] = useState("");
  const hasPassword = account.hasPassword;

  return (
    <DialogContent className="flex max-h-dvh flex-col">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-h-0 min-w-0 gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void onConfirm(hasPassword ? { currentPassword } : {});
        }}
      >
        <ScrollArea className="-m-1 min-h-0" viewportRender={<div className="space-y-4 p-1" />}>
          {extraFields}
          {hasPassword ? (
            <div className="space-y-1.5">
              <FieldLabel htmlFor="step-up-current-password" required>
                {accountT("currentPassword")}
              </FieldLabel>
              <PasswordInput
                autoComplete="current-password"
                disabled={pending}
                inputId="step-up-current-password"
                onValueChange={setCurrentPassword}
                placeholder={accountT("mfaCurrentPasswordRequired")}
                required
                value={currentPassword}
              />
            </div>
          ) : (
            <SsoReauthentication account={account} fromSetup={fromSetup} />
          )}
        </ScrollArea>
        <DialogFooter>
          <Button
            disabled={pending}
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {cancelLabel}
          </Button>
          <Button
            data-agent-confirm={`${title}\n${description}`}
            disabled={
              pending || confirmDisabled || (hasPassword ? !currentPassword : !account.recentSso)
            }
            type="submit"
            variant={destructive ? "destructive" : "default"}
          >
            {pending ? (pendingLabel ?? accountT("mfaWorking")) : confirmLabel}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

export function StepUpAuthDialog(props: StepUpAuthDialogProps) {
  const { open, onOpenChange } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? <StepUpAuthDialogBody {...props} /> : null}
    </Dialog>
  );
}
