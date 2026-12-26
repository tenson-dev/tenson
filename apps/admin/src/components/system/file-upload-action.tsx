import { CloudUploadIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueryClient } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@tenson/ui/components/dialog";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { INVALIDATE_SCOPES, restartQueryScope } from "../../lib/api/query-keys";
import { AttachmentField, useStandaloneUploadQueue } from "../attachments/attachment-field";
import { Can } from "../auth/can";
import { useConfirmLeave, useUnsavedChanges } from "../form/unsaved-changes";

export function FileUploadAction() {
  const t = useTranslations("files");
  const confirmLeave = useConfirmLeave();
  const [open, setOpen] = useState(false);
  return (
    <Can permission={[PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_UPLOAD]}>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (nextOpen) {
            setOpen(true);
            return;
          }
          void confirmLeave().then((confirmed) => {
            if (confirmed) setOpen(false);
          });
        }}
      >
        <DialogTrigger render={<Button size="sm" type="button" />}>
          <HugeiconsIcon icon={CloudUploadIcon} className="size-3.5" aria-hidden="true" />
          {t("upload")}
        </DialogTrigger>
        <DialogContent className="flex max-h-dvh flex-col sm:max-w-xl">
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>{t("upload")}</DialogTitle>
            <DialogDescription>{t("uploadHint")}</DialogDescription>
          </DialogHeader>
          <UploadQueue />
        </DialogContent>
      </Dialog>
    </Can>
  );
}

function UploadQueue() {
  const t = useTranslations("transfer");
  const client = useQueryClient();
  const field = useStandaloneUploadQueue(() => {
    // A refresh failure cannot roll back the confirmed original or warrant another upload.
    void restartQueryScope(client, INVALIDATE_SCOPES.files).catch(() => undefined);
  });
  useUnsavedChanges(() => field.items.some((file) => file.status !== "uploaded"));
  return (
    <>
      <ScrollArea className="-mx-1 min-h-0 px-1">
        <AttachmentField field={field} />
      </ScrollArea>
      <DialogFooter showCloseButton>
        {field.queued > 0 && (
          <Button type="button" onClick={field.start}>
            {t("startUpload", { count: field.queued })}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
