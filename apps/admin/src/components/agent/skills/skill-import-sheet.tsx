import { Upload04Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@tenson/ui/components/button";
import { Field, FieldLabel, FieldDescription } from "@tenson/ui/components/field";
import { Input } from "@tenson/ui/components/input";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetBody,
} from "@tenson/ui/components/sheet";
import { Spinner } from "@tenson/ui/components/spinner";
import { useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction, type ApiFetchClient } from "../../../lib/api/api-action";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import { SkillImportTitle, SkillSettingsSheet, type SkillOptions } from "./skill-settings-sheet";
import { SkillSummary, type Skill } from "./skill-summary";

export function SkillImportSheet({
  options,
  sandboxEnabled,
  canUpdate,
  onClose,
}: {
  options?: SkillOptions;
  sandboxEnabled: boolean | undefined;
  canUpdate: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("agent.skills");
  const [installed, setInstalled] = useState<Skill>();
  const [source, setSource] = useState("");
  const [isDragging, setDragging] = useState(false);
  const sourceId = useId();
  const input = useRef<HTMLInputElement>(null);
  const upload = useApiAction();

  const confirm = useConfirmAction<File | string>();
  const [error, setError] = useState("");
  const messages = {
    fallbackError: t("importFailed"),
    invalidateKeys: INVALIDATE_SCOPES.agentSkills,
    onSuccess: setInstalled,
  };

  function send(api: ApiFetchClient, file: File | string, overwrite = false) {
    if (typeof file === "string")
      return api.POST("/api/agents/skills/import-source", {
        body: { source: file, ...(overwrite ? { overwrite: true } : {}) },
      });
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
  function importSkill(file: File | string) {
    if (upload.pending || (typeof file !== "string" && source.trim())) return;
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
      <SkillSummary item={installed} sandboxEnabled={sandboxEnabled} />
      <div className="space-y-1 border-t bg-muted/25 px-4 py-3 text-xs text-muted-foreground">
        <p>{t("fileCount", { count: installed.fileCount })}</p>
      </div>
    </div>
  );
  if (installed && options && canUpdate)
    return (
      <SkillSettingsSheet
        item={installed}
        onSynced={setInstalled}
        options={options}
        onClose={onClose}
        preview={preview}
      />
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
            <SheetTitle>
              <SkillImportTitle step={installed ? 2 : 1} />
            </SheetTitle>
            <SheetDescription>
              {t(!installed ? "uploadHint" : canUpdate ? "optionsUnavailable" : "readOnlyImport")}
            </SheetDescription>
          </SheetHeader>
          <SheetBody className="space-y-5 px-4 sm:px-6">
            {preview ?? (
              <>
                <form
                  className="space-y-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (source.trim()) importSkill(source.trim());
                  }}
                >
                  <Field>
                    <FieldLabel htmlFor={sourceId}>{t("sourceLabel")}</FieldLabel>
                    <Input
                      id={sourceId}
                      value={source}
                      maxLength={2048}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={t("sourcePlaceholder")}
                      aria-describedby={sourceId + "-help"}
                      disabled={upload.pending}
                      onChange={(event) => {
                        setSource(event.currentTarget.value);
                        setError("");
                        setDragging(false);
                      }}
                    />
                    <FieldDescription id={sourceId + "-help"}>
                      {t("sourceExamples")}
                    </FieldDescription>
                  </Field>
                  <Button
                    type="submit"
                    className="w-full"
                    disabled={!source.trim() || upload.pending}
                  >
                    {upload.pending && source.trim() ? (
                      <>
                        <Spinner aria-hidden />
                        {t("fetching")}
                      </>
                    ) : (
                      t("importSource")
                    )}
                  </Button>
                </form>
                <div className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
                  {t("orUpload")}
                </div>
                <Input
                  hidden
                  disabled={upload.pending || !!source.trim()}
                  ref={input}
                  type="file"
                  accept=".zip,.md"
                  aria-label={t("choose")}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    if (file) importSkill(file);
                    event.currentTarget.value = "";
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  data-dragging={isDragging ? "" : undefined}
                  className="h-44 w-full flex-col gap-3 rounded-xl border-dashed bg-muted/10 text-wrap hover:border-primary data-dragging:border-primary data-dragging:bg-primary/10 data-dragging:ring-2 data-dragging:ring-primary/20"
                  aria-label={t("choose")}
                  disabled={upload.pending || !!source.trim()}
                  onClick={() => input.current?.click()}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (!upload.pending && !source.trim()) setDragging(true);
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                      setDragging(false);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDragging(false);
                    const file = event.dataTransfer.files[0];
                    if (file) importSkill(file);
                  }}
                >
                  {upload.pending && !source.trim() ? (
                    <>
                      <Spinner aria-hidden />
                      {t("uploading")}
                    </>
                  ) : (
                    <>
                      <HugeiconsIcon
                        aria-hidden
                        icon={Upload04Icon}
                        className="size-7 text-muted-foreground"
                      />
                      {t("drop")}
                      <span className="text-xs text-primary">{t("choose")}</span>
                    </>
                  )}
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
        description={(file) =>
          t("replaceHelp", { file: typeof file === "string" ? file : file.name })
        }
        onConfirm={(file, run) => run((api) => send(api, file, true), messages)}
      />
    </>
  );
}
