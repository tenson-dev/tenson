import { AlertCircleIcon, PlayCircleIcon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useSelector } from "@tanstack/react-form";
import { Button } from "@tenson/ui/components/button";
import { FieldTitle } from "@tenson/ui/components/field";
import {
  FileInput,
  FileInputTrigger,
  FileInputDropzone,
  FileInputList,
  FileInputItem,
  FileInputItemRemove,
} from "@tenson/ui/components/file-input";
import {
  SegmentedControl,
  SegmentedControlItem,
  SegmentedControlIndicator,
} from "@tenson/ui/components/segmented-control";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { apiFetchClient } from "../../../lib/api/client";
import { useAdminForm } from "../../form/admin-form";
import { type AgentModel, type ModelCatalog, modelTypes, useEffortOptions } from "./model-catalog";
import { initialInput, testInput } from "./model-debug-input";
import { ModelDebugResults, type ModelTestRun } from "./model-debug-results";
import { ModelPlayground } from "./model-playground";

interface Props {
  catalog: ModelCatalog;
  modelId: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}

type Mode = "chat" | "single" | "compare";

export function ModelDebugSheet(props: Props) {
  const { catalog, modelId, onClose } = props;
  const t = useTranslations("agent.models.debug");
  const modeId = useId();
  const language = catalog.items.find((item) => item.id === modelId)?.type === "llm";
  const alternative = catalog.items.find((item) => item.type === "llm" && item.id !== modelId);
  const [mode, setMode] = useState<Mode>(language ? "chat" : "single");
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="right"
        className={
          mode === "compare"
            ? "data-[side=right]:w-full data-[side=right]:sm:max-w-6xl"
            : mode === "chat"
              ? "data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
              : "data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        }
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2.5">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
              <HugeiconsIcon aria-hidden icon={PlayCircleIcon} className="size-4" />
            </span>
            {t("title")}
          </SheetTitle>
          <SheetDescription>{t("description")}</SheetDescription>
        </SheetHeader>
        {language ? (
          <div className="px-4 pt-4 sm:px-6">
            <FieldTitle className="sr-only" id={modeId}>
              {t("testMode")}
            </FieldTitle>
            <SegmentedControl<Mode>
              size="sm"
              value={mode}
              aria-labelledby={modeId}
              onValueChange={(next) => {
                if (next) setMode(next);
              }}
            >
              <SegmentedControlIndicator />
              <SegmentedControlItem value="chat">{t("chat")}</SegmentedControlItem>
              {alternative ? (
                <SegmentedControlItem value="compare">{t("compare")}</SegmentedControlItem>
              ) : null}
              <SegmentedControlItem value="single">{t("single")}</SegmentedControlItem>
            </SegmentedControl>
          </div>
        ) : null}
        {language && mode === "chat" ? <ModelPlayground {...props} /> : null}
        {language && mode === "compare" && alternative ? (
          <ModelPlayground {...props} otherId={alternative.id} />
        ) : null}
        {!language || mode === "single" ? <SingleTest {...props} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function SingleTest({ catalog, modelId, onSelect }: Props) {
  const t = useTranslations("agent.models.debug");
  const transfer = useTranslations("transfer");
  const chooseId = useId();
  const labels = useTranslations("agent.models");
  const model = catalog.items.find((item) => item.id === modelId)!;
  const { type } = model;
  const effortOptions = useEffortOptions();
  const efforts = effortOptions(catalog.reasoningEfforts[modelId]?.debug);
  const groups = Map.groupBy(catalog.items, (item) => item.type);
  const connections = new Map(catalog.connections.map((item) => [item.id, item]));
  const ark = connections.get(model.connectionId)!.provider === "ark";
  function defaults(item: AgentModel) {
    const provider = connections.get(item.connectionId)!.provider;
    // These APIs restrict sampling parameters on some reasoning models. Only send explicit overrides.
    const useModelSampling = provider === "openai" || provider === "anthropic";
    return {
      ...initialInput,
      type: item.type,
      modelId: item.id,
      temperature: useModelSampling ? null : initialInput.temperature,
      topP: useModelSampling ? null : initialInput.topP,
    };
  }
  const [history, setHistory] = useState<ModelTestRun[]>([]);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  // A test is a one-off inference, not a catalog mutation. Its media and response must not enter the idempotency cache.
  const action = useApiAction(apiFetchClient);
  const form = useAdminForm({
    defaultValues: defaults(model),
    listeners: {
      onChange: ({ fieldApi, formApi }) => {
        if (fieldApi.name === "mode") {
          formApi.setFieldValue("file", null);
          setHistory([]);
          setError("");
        }
      },
    },
    onSubmit: async ({ value }) => {
      const submission = testInput(type, value, ark, model.supportsVision);
      if (submission.blocked) return;
      const { file, documents } = submission;
      const candidates = file ? [...documents, file.name] : documents;
      const request = new AbortController();
      controller.current = request;
      setError("");
      let preview: string;
      await action.run(
        async (api) => {
          const body = await submission.build();
          // Snapshot the submitted payload without keeping uploaded bytes in browser history.
          preview = JSON.stringify(
            { model: model.name, ...body },
            (key, item) =>
              file && (key === "image" || key === "audio")
                ? { name: file.name, mime: file.type, size: file.size }
                : item,
            2,
          );
          return api.POST("/api/agents/models/{id}/debug", {
            params: { path: { id: modelId } },
            body,
            signal: request.signal,
          });
        },
        {
          fallbackError: t("failure"),
          notifyError: setError,
          onSuccess: (result) => {
            if (!result) return;
            setHistory((runs) =>
              [{ id: (runs[0]?.id ?? 0) + 1, result, preview, candidates }, ...runs].slice(0, 6),
            );
          },
        },
      );
    },
  });
  const values = useSelector(form.store, (state) => state.values);
  const pending = useSelector(form.store, (state) => state.isSubmitting);
  const {
    needsText,
    imageOnly,
    similarity,
    needsDocuments,
    needsCandidates,
    tooMany,
    needsFile,
    showFile,
    formats,
    file,
    fileError,
    blocked,
  } = testInput(type, values, ark, model.supportsVision);
  function select(id: string) {
    if (modelId === id) return;
    form.reset(defaults(catalog.items.find((item) => item.id === id)!));
    setError("");
    setHistory([]);
    onSelect(id);
  }
  return (
    <form.AppForm>
      <form.Form className="flex min-h-0 flex-1 flex-col" blocked={blocked || pending}>
        <SheetBody className="space-y-4 px-4 sm:px-6">
          <section className="space-y-3 rounded-xl border bg-muted/20 p-4">
            <h3 className="text-sm font-semibold">{t("select")}</h3>
            <div className="grid items-start gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <form.AppField name="type">
                {(field) => (
                  <field.Select
                    label={labels("type")}
                    value={type}
                    disabled={pending}
                    items={modelTypes
                      .filter((key) => groups.has(key))
                      .map((value) => ({ value, label: labels(value) }))}
                    onValueChange={(next) => select(groups.get(next)![0]!.id)}
                  />
                )}
              </form.AppField>
              <form.AppField name="modelId">
                {(field) => (
                  <field.Select
                    label={t("model")}
                    value={modelId}
                    disabled={pending}
                    items={groups.get(type)!.map((item) => ({
                      value: item.id,
                      label: [
                        item.displayName || item.name,
                        connections.get(item.connectionId)!.name,
                      ].join(" · "),
                    }))}
                    onValueChange={select}
                  />
                )}
              </form.AppField>
            </div>
          </section>
          <fieldset
            disabled={pending}
            className="min-w-0 space-y-3 rounded-xl border bg-muted/20 p-4"
          >
            <h3 className="text-sm font-semibold">{t("input")}</h3>
            {type === "embedding" ? (
              <form.AppField name="mode">
                {(field) => (
                  <field.Segmented
                    label={t("mode")}
                    items={[
                      { value: "text", label: t("text") },
                      ...(ark ? [{ value: "image", label: t("image") }] : []),
                      { value: "similarity", label: t("similarity") },
                    ]}
                  />
                )}
              </form.AppField>
            ) : null}
            {showFile ? (
              <form.AppField name="file">
                {(field) => (
                  <field.Control
                    label={t(type === "asr" ? "audio" : similarity ? "imageCandidate" : "image")}
                    required={needsFile}
                    description={t("fileHint", {
                      formats: type === "asr" ? "WAV, MP3, M4A, WebM" : "PNG, JPEG, WebP",
                    })}
                  >
                    {(attrs) => (
                      <FileInput
                        aria-labelledby={attrs["aria-labelledby"]}
                        disabled={pending}
                        accept={formats.options.join(",")}
                        multiple={false}
                        onReject={() => {
                          field.handleChange(null);
                          setError(t("fileError"));
                        }}
                        onValueChange={(files) => {
                          setError("");
                          field.handleChange(files[0] ?? null);
                        }}
                        value={file ? [file] : []}
                      >
                        <FileInputDropzone className="flex-row flex-wrap bg-background text-sm">
                          <span className="text-muted-foreground">{transfer("dropFiles")}</span>
                          <FileInputTrigger
                            {...attrs}
                            aria-labelledby={attrs["aria-labelledby"] + " " + chooseId}
                            aria-invalid={fileError}
                          >
                            <span id={chooseId}>{transfer("chooseFiles")}</span>
                          </FileInputTrigger>
                        </FileInputDropzone>
                        <FileInputList aria-label={transfer("queuedFiles")}>
                          <FileInputItem>
                            {({ file: item }) => (
                              <>
                                {!fileError && type !== "asr" ? <ImagePreview file={item} /> : null}
                                <span className="min-w-0 flex-1 truncate" title={item.name}>
                                  {item.name}
                                </span>
                                <FileInputItemRemove
                                  aria-label={transfer("removeQueued", { fileName: item.name })}
                                />
                              </>
                            )}
                          </FileInputItem>
                        </FileInputList>
                      </FileInput>
                    )}
                  </field.Control>
                )}
              </form.AppField>
            ) : null}
            {fileError ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs leading-relaxed text-destructive"
              >
                <HugeiconsIcon
                  aria-hidden
                  icon={AlertCircleIcon}
                  className="mt-0.5 size-4 shrink-0"
                />
                <span>{t("fileError")}</span>
              </div>
            ) : null}
            {type !== "asr" && !imageOnly ? (
              <form.AppField name="input">
                {(field) => (
                  <field.Textarea
                    label={t(
                      needsDocuments
                        ? "query"
                        : type === "llm"
                          ? file
                            ? "vision"
                            : "prompt"
                          : "embedding",
                    )}
                    placeholder={t(
                      needsDocuments
                        ? "queryPlaceholder"
                        : type === "llm"
                          ? file
                            ? "visionPlaceholder"
                            : "promptPlaceholder"
                          : "embeddingPlaceholder",
                    )}
                    required={needsText}
                    maxLength={16000}
                    rows={4}
                  />
                )}
              </form.AppField>
            ) : null}
            {needsDocuments ? (
              <form.AppField name="documents">
                {(field) => (
                  <field.Textarea
                    label={t(similarity ? "candidates" : "documents")}
                    placeholder={t(similarity ? "candidatesPlaceholder" : "documentsPlaceholder")}
                    required={needsCandidates}
                    description={t("lines")}
                    rows={4}
                  />
                )}
              </form.AppField>
            ) : null}
            {tooMany ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs leading-relaxed text-destructive"
              >
                <HugeiconsIcon
                  aria-hidden
                  icon={AlertCircleIcon}
                  className="mt-0.5 size-4 shrink-0"
                />
                <span>{t("tooMany")}</span>
              </div>
            ) : null}
          </fieldset>
          {type === "llm" ? (
            <fieldset
              disabled={pending}
              className="min-w-0 space-y-3 rounded-xl border bg-muted/20 p-4"
            >
              <h3 className="text-sm font-semibold">{t("parameters")}</h3>
              <form.AppField name="systemPrompt">
                {(field) => (
                  <field.Textarea
                    label={t("system")}
                    placeholder={t("systemPlaceholder")}
                    rows={2}
                    maxLength={16000}
                  />
                )}
              </form.AppField>
              <div className="grid grid-cols-2 items-start gap-3">
                <form.AppField name="temperature">
                  {(field) => (
                    <field.Number
                      label={t("temperature")}
                      placeholder={t("default")}
                      min={0}
                      max={2}
                      step={0.1}
                    />
                  )}
                </form.AppField>
                <form.AppField name="topP">
                  {(field) => (
                    <field.Number
                      label={t("topP")}
                      placeholder={t("default")}
                      min={0.01}
                      max={1}
                      step={0.1}
                    />
                  )}
                </form.AppField>
              </div>
              <div className={efforts.length ? "grid grid-cols-2 items-start gap-3" : undefined}>
                <form.AppField name="maxTokens">
                  {(field) => (
                    <field.Number label={t("tokens")} min={1} max={8192} step={1} required />
                  )}
                </form.AppField>
                {efforts.length ? (
                  <form.AppField name="effort">
                    {(field) => <field.Select label={t("effort")} items={efforts} />}
                  </form.AppField>
                ) : null}
              </div>
            </fieldset>
          ) : null}
          {error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs leading-relaxed text-destructive"
            >
              <HugeiconsIcon
                aria-hidden
                icon={AlertCircleIcon}
                className="mt-0.5 size-4 shrink-0"
              />
              <span>{error}</span>
            </div>
          ) : null}
          {history.length ? <ModelDebugResults key={history[0]!.id} history={history} /> : null}
        </SheetBody>
        <SheetFooter className="flex-row justify-end px-4 sm:px-6">
          <Button type="submit" size="sm" disabled={blocked || pending}>
            <HugeiconsIcon
              aria-hidden
              icon={pending ? RefreshIcon : PlayCircleIcon}
              className={pending ? "animate-spin" : undefined}
            />
            {t(pending ? "running" : "run")}
          </Button>
        </SheetFooter>
      </form.Form>
    </form.AppForm>
  );
}

function ImagePreview({ file }: { file: File }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const src = URL.createObjectURL(file);
    ref.current!.src = src;
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return <img ref={ref} alt="" className="size-16 rounded-md border object-contain" />;
}
