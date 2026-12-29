import { Copy01Icon, ShieldKeyIcon } from "@hugeicons/core-free-icons";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tenson/ui/components/dialog";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import type { MfaFactorProps } from "../mfa-security-panel";
import { StepUpAuthDialog } from "../step-up-auth-dialog";

export function RecoveryCodesCard({
  account,
  action,
  fromSetup,
  enabled,
  remaining,
  revealedCodes,
  onReveal,
  onClose,
  copyText,
}: Pick<MfaFactorProps, "account" | "action" | "fromSetup"> & {
  enabled: boolean;
  remaining: number;
  revealedCodes: string[] | null;
  onReveal: (codes: string[]) => void;
  onClose: () => void;
  copyText: (text: string) => Promise<void>;
}) {
  const t = useTranslations("account");
  const [open, setOpen] = useState(false);
  async function regenerate(confirmation: { currentPassword?: string }) {
    await action.run(
      (api) => api.POST("/api/me/mfa/recovery-codes/regenerate", { body: confirmation }),
      {
        fallbackError: t("mfaRecoveryRegenerateFailed"),
        successMessage: t("mfaRecoveryRegeneratedToast"),
        invalidateKeys: INVALIDATE_SCOPES.meMfa,
        onSuccess: (regenerated) => {
          setOpen(false);
          if (regenerated) onReveal(regenerated.recoveryCodes);
        },
      },
    );
  }
  return (
    <>
      {enabled ? (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4 sm:flex-nowrap">
            <div className="flex min-w-0 flex-1 items-start gap-3 max-sm:basis-auto">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
                <HugeiconsIcon aria-hidden="true" className="size-4" icon={ShieldKeyIcon} />
              </div>
              <div className="min-w-0 space-y-1">
                <CardTitle>{t("mfaRecoveryTitle")}</CardTitle>
                <CardDescription>{t("mfaRecoveryDescription")}</CardDescription>
              </div>
            </div>
            <Button
              className="shrink-0"
              disabled={action.pending}
              onClick={() => setOpen(true)}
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
                {t("mfaRecoveryRemaining", { count: remaining })}
              </span>
              <DictBadge variant={remaining <= 2 ? "warning" : "success"}>{remaining}</DictBadge>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <StepUpAuthDialog
        open={open}
        onOpenChange={setOpen}
        title={t("mfaRecoveryRegenerate")}
        description={t("mfaRegenerateRecoveryPrompt")}
        confirmLabel={t("mfaConfirmRecoveryRegenerate")}
        cancelLabel={t("mfaCancelSetup")}
        pending={action.pending}
        account={account}
        fromSetup={fromSetup}
        onConfirm={regenerate}
      />
      <Dialog open={revealedCodes !== null} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="flex max-h-dvh flex-col" data-agent-hidden>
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
            <Button onClick={onClose} type="button">
              {t("mfaSavedCodesConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
