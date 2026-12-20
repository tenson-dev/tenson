import { Upload04Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@tenson/ui/components/button";
import { Input } from "@tenson/ui/components/input";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetBody,
} from "@tenson/ui/components/sheet";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction, type ApiFetchClient } from "../../lib/api-action";
import { useConfirmAction } from "../../lib/confirm-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { SkillSettingsSheet, type SkillOptions } from "./skill-settings-sheet";
import { SkillSummary, type Skill } from "./skill-summary";

export function SkillImportSheet({
  options,
  canUpdate,
  onClose,
}: {
  options?: SkillOptions;
  canUpdate: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("agent.skills");
  const [installed, setInstalled] = useState<Skill>();
  const input = useRef<HTMLInputElement>(null);
  const upload = useApiAction();

  const confirm = useConfirmAction<File>();
  const [error, setError] = useState("");
  const messages = {
    fallbackError: t("importFailed"),
    invalidateKeys: INVALIDATE_SCOPES.agentSkills,
    onSuccess: setInstalled,
  };

  function send(api: ApiFetchClient, file: File, overwrite = false) {
    return api.POST("/api/agents/skills/import-file", {
      body: { file: file.name, ...(overwrite ? { overwrite: "true" as const } : {}) },
      bodySerializer(body) {
        const form = new FormData();
        form.set("file", file, body.file);
        if (body.overwrite) form.set("overwrite", body.overwrite);
        return form;
      },
    });
  }
  function importFile(file: File) {
    setError("");
    let conflict = false;
    void upload.run(
      async (api) => {
        const result = await send(api, file);
        conflict = result.response.status === 409 && result.error?.messageKey === "errors.conflict";
        return result;
      },
      {
        ...messages,
        notifyError: (message) => {
          if (conflict && canUpdate) confirm.request(file);
          else setError(message);
        },
      },
    );
  }
  const preview = installed && (
    <div className="rounded-xl border bg-card">
      <SkillSummary item={installed} />
      <div className="space-y-1 border-t bg-muted/25 px-4 py-3 text-xs text-muted-foreground">
        <p>{t("fileCount", { count: installed.fileCount })}</p>
        {installed.hasScripts && <p>{t("scriptsNotice")}</p>}
      </div>
    </div>
  );
  if (installed && options && canUpdate)
    return (
      <SkillSettingsSheet item={installed} options={options} onClose={onClose} preview={preview} />
    );
  return (
    <>
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open && !upload.pending) onClose();
        }}
      >
        <SheetContent
          side="right"
          className="data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        >
          <SheetHeader>
            <SheetTitle>{t(installed ? "configure" : "stepOne")}</SheetTitle>
            <SheetDescription>
              {t(!installed ? "uploadHint" : canUpdate ? "optionsUnavailable" : "readOnlyImport")}
            </SheetDescription>
          </SheetHeader>
          <SheetBody className="space-y-5 px-4 sm:px-6">
            {preview ?? (
              <>
                <Input
                  hidden
                  ref={input}
                  type="file"
                  accept=".zip,.md"
                  aria-label={t("choose")}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    if (file) importFile(file);
                    event.currentTarget.value = "";
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="h-52 w-full flex-col gap-3 rounded-xl border-dashed bg-muted/10 text-wrap hover:border-primary"
                  aria-label={t("choose")}
                  disabled={upload.pending}
                  onClick={() => input.current?.click()}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault();
                    const file = event.dataTransfer.files[0];
                    if (file) importFile(file);
                  }}
                >
                  <HugeiconsIcon
                    aria-hidden
                    icon={Upload04Icon}
                    className="size-7 text-muted-foreground"
                  />
                  {t("drop")}
                  <span className="text-xs text-primary">{t("choose")}</span>
                </Button>
                {error && (
                  <p role="alert" className="text-sm text-destructive">
                    {error}
                  </p>
                )}
              </>
            )}
          </SheetBody>
        </SheetContent>
      </Sheet>
      <ConfirmActionDialog
        controller={confirm}
        title={t("replaceTitle")}
        confirmText={t("replace")}
        description={(file) => t("replaceHelp", { file: file.name })}
        onConfirm={(file, run) => run((api) => send(api, file, true), messages)}
      />
    </>
  );
}
