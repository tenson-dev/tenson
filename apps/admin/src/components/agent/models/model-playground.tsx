import { useSelector } from "@tanstack/react-form";
import { modelProtocols, resolveModelProtocol } from "@tenson/shared";
import { MessageText } from "@tenson/ui/ai-elements/message";
import { Reasoning } from "@tenson/ui/ai-elements/reasoning";
import { Button } from "@tenson/ui/components/button";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { SheetFooter } from "@tenson/ui/components/sheet";
import { memo, useEffect, useRef } from "react";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../../lib/i18n/format";
import { useAdminForm } from "../../form/admin-form";
import { type ConnectedModel, type ModelCatalog, useEffortOptions } from "./model-catalog";
import { initialInput } from "./model-debug-input";
import { protocolLabels } from "./model-protocols";
import { type Summary, useModelDebug } from "./use-model-debug";

function DebugMetrics({ summary }: { summary: Summary }) {
  const t = useTranslations("agent.models.debug");
  const { formatNumber } = useAdminFormat();
  const { ttftMs, elapsedMs, tokensPerSecond, usage } = summary;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 border-t pt-2 text-xs text-muted-foreground tabular-nums">
      <span>{t("ttft", { ms: ttftMs })}</span>
      <span>{t("elapsed", { ms: elapsedMs })}</span>
      <span>
        {t("rate", {
          value:
            tokensPerSecond === null
              ? "—"
              : formatNumber(tokensPerSecond, { maximumFractionDigits: 2 }),
        })}
      </span>
      {usage.inputTokens !== null ? (
        <span>{t("inputTokens", { count: usage.inputTokens })}</span>
      ) : null}
      {usage.outputTokens !== null ? (
        <span>{t("outputTokens", { count: usage.outputTokens })}</span>
      ) : null}
      <span>
        {usage.totalTokens === null ? t("noUsage") : t("totalTokens", { count: usage.totalTokens })}
      </span>
    </div>
  );
}

type ConversationState = ReturnType<typeof useModelDebug>;

const Reply = memo(function Reply({
  turn,
  generating,
}: {
  turn: ConversationState["turns"][number];
  generating: boolean;
}) {
  const t = useTranslations("agent.models.debug");
  return (
    <section className="space-y-3">
      <div className="ml-auto w-fit max-w-[90%] rounded-xl bg-muted px-3 py-2 wrap-anywhere whitespace-pre-wrap">
        {turn.prompt}
      </div>
      <Reasoning text={turn.reasoning} streaming={generating && !turn.text} />
      <MessageText text={turn.text} />
      {generating && !turn.text && !turn.reasoning ? (
        <span className="text-xs text-muted-foreground">{t("running")}</span>
      ) : null}
      {turn.summary ? <DebugMetrics summary={turn.summary} /> : null}
      {turn.stopped ? <span className="text-xs text-muted-foreground">{t("stopped")}</span> : null}
      {turn.error ? (
        <div className="text-destructive" role="alert">
          {turn.error}
        </div>
      ) : null}
    </section>
  );
});

function Conversation({
  turns,
  pending,
  label,
}: Pick<ConversationState, "turns" | "pending"> & { label: string }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (turns.length) end.current?.scrollIntoView({ block: "nearest" });
  }, [turns]);
  return (
    <div className="min-w-0 space-y-4" role="log" aria-label={label}>
      {turns.map((turn, index) => {
        const generating = pending && index === turns.length - 1;
        return <Reply key={turn.id} turn={turn} generating={generating} />;
      })}
      <div ref={end} />
    </div>
  );
}

export function ModelPlayground({
  models: available,
  selected,
  reasoningEfforts,
  onSelect,
  onClose,
  other,
}: {
  models: ConnectedModel[];
  selected: ConnectedModel;
  other?: ConnectedModel;
  reasoningEfforts: ModelCatalog["reasoningEfforts"];
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations("agent.models.debug");
  const scenes = useTranslations("agent.settings.scenes");
  const options = useEffortOptions();
  const models = available.filter(({ model }) => model.type === "llm");
  const byId = new Map(models.map((item) => [item.model.id, item]));
  function selection({ model, connection }: ConnectedModel) {
    const api = resolveModelProtocol(connection.provider, model.api);
    return { id: model.id, api, effort: initialInput.effort };
  }
  const a = useModelDebug();
  const b = useModelDebug();
  const comparing = !!other;
  const sides = comparing ? (["A", "B"] as const) : (["A"] as const);
  const conversations = { A: a, B: b };
  const pending = a.pending || b.pending;
  const form = useAdminForm({
    defaultValues: {
      A: selection(selected),
      B: selection(other ?? selected),
      systemPrompt: "",
      prompt: "",
      temperature: null as number | null,
      topP: null as number | null,
      maxTokens: initialInput.maxTokens,
    },
    onSubmit: ({ value, formApi }) => {
      const { prompt, systemPrompt, temperature, topP, maxTokens } = value;
      formApi.setFieldValue("prompt", "");
      for (const side of sides) {
        const model = value[side];
        void conversations[side].send(model.id, prompt.trim(), {
          api: model.api,
          reasoningEffort: model.effort === "default" ? undefined : model.effort,
          systemPrompt: systemPrompt.trim() || undefined,
          temperature: temperature ?? undefined,
          topP: topP ?? undefined,
          maxTokens: maxTokens ?? undefined,
        });
      }
    },
  });
  const values = useSelector(form.store, (state) => state.values);
  // B 侧可独立改选，刷新后不能把已有对话发给另一个模型。
  const missing = sides.some((side) => !byId.has(values[side].id));
  useEffect(() => {
    if (missing) onClose();
  }, [missing, onClose]);
  if (missing) return null;
  const blocked = pending || !values.prompt.trim();
  const grid = comparing ? "grid grid-cols-2 gap-3" : "grid grid-cols-1";
  return (
    <form.AppForm>
      <form.Form blocked={blocked} className="flex min-h-0 flex-1 flex-col">
        <ScrollArea className="max-h-[42dvh] shrink-0">
          <div className="space-y-3 px-4 py-3 sm:px-6">
            <div className={grid}>
              {sides.map((side) => {
                const model = values[side];
                const current = byId.get(model.id);
                if (!current) return null;
                const protocols = modelProtocols(current.connection.provider);
                const efforts = options(reasoningEfforts[model.id]?.[model.api]);
                const suffix = comparing ? " " + side : "";
                const opposite = side === "A" ? "B" : "A";
                return (
                  <div key={side} className="grid min-w-0 content-start gap-3 sm:grid-cols-2">
                    <div
                      className={comparing || efforts.length ? "min-w-0 sm:col-span-2" : "min-w-0"}
                    >
                      <form.AppField name={`${side}.id`}>
                        {(field) => (
                          <field.Select
                            label={t("model") + suffix}
                            disabled={pending}
                            items={models.map(({ model: item, connection }) => ({
                              value: item.id,
                              label: (item.displayName || item.name) + " · " + connection.name,
                            }))}
                            onValueChange={(id) => {
                              const next = byId.get(id);
                              if (!next || id === model.id) return;
                              // Selecting the other side swaps models, keeping a distinct pair even in a two-model catalog.
                              if (comparing && values[opposite].id === id) {
                                form.setFieldValue(opposite, selection(current));
                                conversations[opposite].clear();
                                if (opposite === "A") onSelect(model.id);
                              }
                              conversations[side].clear();
                              form.setFieldValue(side, selection(next));
                              if (side === "A") onSelect(id);
                            }}
                          />
                        )}
                      </form.AppField>
                    </div>
                    <form.AppField name={`${side}.api`}>
                      {(field) => (
                        <field.Select
                          label={scenes("api") + suffix}
                          disabled={pending || protocols.length === 1}
                          items={protocols.map((value) => ({
                            value,
                            label: protocolLabels[value],
                          }))}
                          onValueChange={(api) =>
                            form.setFieldValue(side, { ...model, api, effort: "default" })
                          }
                        />
                      )}
                    </form.AppField>
                    {efforts.length ? (
                      <form.AppField name={`${side}.effort`}>
                        {(field) => (
                          <field.Select
                            label={t("effort") + suffix}
                            items={efforts}
                            disabled={pending}
                          />
                        )}
                      </form.AppField>
                    ) : null}
                  </div>
                );
              })}
            </div>
            <fieldset
              className="min-w-0 space-y-3 rounded-xl border bg-muted/20 p-3"
              disabled={pending}
            >
              <form.AppField name="systemPrompt">
                {(field) => (
                  <field.Textarea
                    label={t("system")}
                    placeholder={t("systemPlaceholder")}
                    maxLength={16000}
                    rows={2}
                  />
                )}
              </form.AppField>
              <div className="grid gap-3 sm:grid-cols-3">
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
                      step={0.01}
                    />
                  )}
                </form.AppField>
                <form.AppField name="maxTokens">
                  {(field) => (
                    <field.Number
                      label={t("tokens")}
                      placeholder={t("default")}
                      min={1}
                      max={8192}
                      step={1}
                    />
                  )}
                </form.AppField>
              </div>
            </fieldset>
          </div>
        </ScrollArea>
        <div className={grid + " min-h-0 flex-1 px-4 pb-3 sm:px-6"}>
          {sides.map((side) => {
            const conversation = conversations[side];
            return (
              <div key={side} className="flex min-h-0 min-w-0 flex-col rounded-xl border">
                {comparing ? (
                  <div className="flex flex-wrap items-center gap-1 border-b bg-muted/30 px-3 py-1">
                    <strong className="mr-auto">{side}</strong>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={!conversation.turns.length}
                      onClick={conversation.clear}
                    >
                      {t("clearSide", { side })}
                    </Button>
                    {conversation.pending ? (
                      <Button type="button" variant="outline" size="sm" onClick={conversation.stop}>
                        {t("stopSide", { side })}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                <ScrollArea className="min-h-0 flex-1">
                  <div className="p-3">
                    <Conversation
                      turns={conversation.turns}
                      pending={conversation.pending}
                      label={t("model") + (comparing ? " " + side : "")}
                    />
                  </div>
                </ScrollArea>
              </div>
            );
          })}
        </div>
        <SheetFooter className="px-4 sm:px-6">
          <form.AppField name="prompt">
            {(field) => (
              <field.Textarea
                label={t("prompt")}
                required
                placeholder={t("promptPlaceholder")}
                rows={2}
                maxLength={16000}
              />
            )}
          </form.AppField>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                a.clear();
                b.clear();
              }}
              disabled={!a.turns.length && !b.turns.length}
            >
              {t(comparing ? "clearAll" : "clear")}
            </Button>
            {pending ? (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  a.stop();
                  b.stop();
                }}
              >
                {t(comparing ? "stopAll" : "stop")}
              </Button>
            ) : (
              <Button type="submit" size="sm" disabled={blocked}>
                {t("send")}
              </Button>
            )}
          </div>
        </SheetFooter>
      </form.Form>
    </form.AppForm>
  );
}
