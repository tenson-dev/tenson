import { REDACTED_VALUE } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tenson/ui/components/dialog";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { toast } from "@tenson/ui/components/toast";
import { useTranslations } from "use-intl";

import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import type { UseConfirmActionResult } from "../../../lib/hooks/confirm-action";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import type { WebhookConfirmAction } from "./subscriptions";

export function SigningSecretDialog({
  revealedSecret,
  setRevealedSecret,
}: {
  revealedSecret: string | null;
  setRevealedSecret: (secret: string | null) => void;
}) {
  const t = useTranslations("operations");
  const copySecret = async () => {
    if (!revealedSecret) return;
    try {
      await navigator.clipboard.writeText(revealedSecret);
      toast.success(t("webhooksSecretCopied"));
    } catch {
      toast.error(t("stackCopyFailed"));
    }
  };

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) setRevealedSecret(null);
      }}
      open={Boolean(revealedSecret)}
    >
      <DialogContent className="flex max-h-dvh flex-col sm:max-w-lg" data-agent-hidden>
        <DialogHeader>
          <DialogTitle>{t("webhooksSecretDialogTitle")}</DialogTitle>
          <DialogDescription>{t("webhooksSecretDialogDescription")}</DialogDescription>
        </DialogHeader>
        <ScrollArea className="min-h-0">
          <code className="block rounded-md bg-muted p-3 font-mono text-xs break-all select-all">
            {revealedSecret}
          </code>
        </ScrollArea>
        <DialogFooter>
          <Button onClick={() => void copySecret()} type="button" variant="outline">
            {t("webhooksCopySecret")}
          </Button>
          <Button onClick={() => setRevealedSecret(null)} type="button">
            {t("webhooksClose")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SubscriptionConfirmDialog({
  confirm,
  setRevealedSecret,
}: {
  confirm: UseConfirmActionResult<WebhookConfirmAction>;
  setRevealedSecret: (secret: string) => void;
}) {
  const t = useTranslations("operations");
  return (
    <ConfirmActionDialog
      confirmText={(item) => (item.kind === "delete" ? t("delete") : t("webhooksRotateSecret"))}
      controller={confirm}
      description={(item) =>
        item.kind === "delete"
          ? t("webhooksConfirmDelete", { name: item.subscription.name })
          : t("webhooksRotateSecretConfirm", { name: item.subscription.name })
      }
      onConfirm={(item, run) => {
        if (item.kind === "delete") {
          return run(
            (api) =>
              api.DELETE("/api/webhooks/{id}", {
                params: { path: { id: item.subscription.id } },
              }),
            {
              fallbackError: t("webhooksDeleteFailed"),
              successMessage: t("webhooksDeleted", { name: item.subscription.name }),
              invalidateKeys: INVALIDATE_SCOPES.webhooks,
            },
          );
        }
        return run(
          (api) =>
            api.POST("/api/webhooks/{id}/rotate-secret", {
              params: { path: { id: item.subscription.id } },
            }),
          {
            fallbackError: t("webhooksRotateSecretFailed"),
            successMessage: t("webhooksRotateSecretSucceeded", { name: item.subscription.name }),
            invalidateKeys: INVALIDATE_SCOPES.webhooks,
            onSuccess: (rotated) => {
              if (rotated?.signingSecret && rotated.signingSecret !== REDACTED_VALUE) {
                setRevealedSecret(rotated.signingSecret);
              }
            },
          },
        );
      }}
      title={(item) => (item.kind === "delete" ? t("confirmDeletion") : t("webhooksRotateSecret"))}
      variant={(item) => (item.kind === "delete" ? "destructive" : "default")}
    />
  );
}
