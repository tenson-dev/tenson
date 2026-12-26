import { AiBrain01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tenson/ui/components/select";
import { cn } from "@tenson/ui/lib/utils";
import { useTranslations } from "use-intl";

import { type AgentCapabilities, useAgentCapabilitiesQuery } from "../shared/capabilities";
import { useEffortOptions } from "./model-catalog";

export { type AgentCapabilities, useAgentCapabilitiesQuery };
export type CapabilityModel = AgentCapabilities["models"][number];
type EffortOptions = NonNullable<CapabilityModel["reasoningEfforts"]>;
export type ReasoningEffort = EffortOptions["levels"][number];
const noEfforts: EffortOptions = { levels: [], required: false };

export interface ModelOverrideState {
  modelId: string;
  reasoningEffort: ReasoningEffort | "default";
}

export const DEFAULT_MODEL_OVERRIDE: ModelOverrideState = {
  modelId: "default",
  reasoningEffort: "default",
};

function selectEffort(
  value: ModelOverrideState["reasoningEffort"],
  options: EffortOptions,
): ModelOverrideState["reasoningEffort"] {
  if (value !== "default" && options.levels.includes(value)) return value;
  return options.required ? (options.levels[0] ?? "default") : "default";
}

export function resolveEffectiveModelOverride(
  state: ModelOverrideState,
  capabilities: AgentCapabilities | undefined,
) {
  if (
    !capabilities?.allowSessionModelOverride ||
    !capabilities.chatReady ||
    !capabilities.defaultChat
  ) {
    return null;
  }
  const { defaultChat } = capabilities;
  const defaultModel = capabilities.models.find((m) => m.id === defaultChat.modelId);
  const selectableModels = capabilities.models.filter(
    ({ reasoningEfforts }) => !reasoningEfforts?.required || reasoningEfforts.levels.length > 0,
  );
  const selectedModelValue =
    state.modelId !== "default" &&
    selectableModels.some((m) => m.id === state.modelId && m.id !== defaultChat.modelId)
      ? state.modelId
      : "default";
  const activeIsDefault = selectedModelValue === "default";
  const activeModel = activeIsDefault
    ? defaultModel
    : selectableModels.find((m) => m.id === selectedModelValue);
  const activeEfforts = activeModel?.reasoningEfforts ?? noEfforts;
  const selectedEffortValue = selectEffort(state.reasoningEffort, activeEfforts);

  return {
    defaultChat,
    defaultModel,
    selectableModels,
    selectedModelValue,
    activeIsDefault,
    activeEfforts,
    selectedEffortValue,
  };
}

export function buildModelOverrideProps(
  state: ModelOverrideState,
  capabilities: AgentCapabilities | undefined,
): { modelId?: string; reasoningEffort?: ReasoningEffort } {
  const resolved = resolveEffectiveModelOverride(state, capabilities);
  if (!resolved) return {};
  const result: { modelId?: string; reasoningEffort?: ReasoningEffort } = {};
  if (resolved.selectedModelValue !== "default") {
    result.modelId = resolved.selectedModelValue;
  }
  if (
    resolved.selectedEffortValue !== "default" &&
    (!resolved.activeIsDefault ||
      resolved.selectedEffortValue !== resolved.defaultChat.reasoningEffort)
  ) {
    result.reasoningEffort = resolved.selectedEffortValue;
  }
  return result;
}

export function ModelOverrideBar({
  capabilities,
  value,
  disabled,
  onChange,
}: {
  capabilities: AgentCapabilities | undefined;
  value: ModelOverrideState;
  disabled: boolean;
  onChange: (next: ModelOverrideState) => void;
}) {
  const t = useTranslations("shell.copilot.modelOverride");
  const effortOptions = useEffortOptions();

  const resolved = resolveEffectiveModelOverride(value, capabilities);
  if (!resolved) {
    return null;
  }

  const {
    defaultChat,
    defaultModel,
    selectableModels,
    selectedModelValue,
    activeEfforts,
    selectedEffortValue,
  } = resolved;
  const hasMultipleModels = selectableModels.length > 1;
  const effortItems = effortOptions(activeEfforts.levels, activeEfforts.required);

  if (!hasMultipleModels && effortItems.length === 0) return null;

  const defaultLabel = defaultModel
    ? t("defaultModel", { name: defaultModel.displayName || defaultModel.name })
    : t("defaultEffort");
  const modelItems: Array<{ value: string; label: string }> = [
    { value: "default", label: defaultLabel },
    ...selectableModels
      .filter((model) => model.id !== defaultChat.modelId)
      .map((model) => ({
        value: model.id,
        label: model.displayName || model.name,
      })),
  ];

  function handleModelChange(nextModelId: string | null) {
    if (!nextModelId) return;
    const nextIsDefault = nextModelId === "default";
    const nextModel = nextIsDefault
      ? defaultModel
      : selectableModels.find((m) => m.id === nextModelId);
    const nextEffort = selectEffort(
      value.reasoningEffort,
      nextModel?.reasoningEfforts ?? noEfforts,
    );
    onChange({ modelId: nextModelId, reasoningEffort: nextEffort });
  }

  function handleEffortChange(nextEffort: string | null) {
    if (!nextEffort) return;
    onChange({
      modelId: selectedModelValue,
      reasoningEffort: nextEffort as ReasoningEffort | "default",
    });
  }

  const triggerClass =
    "h-7 gap-1 rounded-full border-transparent bg-transparent px-2 text-xs font-medium text-muted-foreground shadow-none hover:bg-muted/80 hover:text-foreground focus-visible:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring/20 [&_svg]:size-3.5";

  return (
    <fieldset
      aria-label={t("label")}
      className="m-0 flex min-w-0 flex-wrap items-center gap-0.5 border-0 p-0"
    >
      {hasMultipleModels && (
        <Select
          items={modelItems}
          value={selectedModelValue}
          onValueChange={handleModelChange}
          disabled={disabled}
        >
          <SelectTrigger
            aria-label={t("model")}
            size="sm"
            className={cn(triggerClass, "max-w-48 min-w-0")}
            title={t("model")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {modelItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {effortItems.length > 0 && (
        <Select
          items={effortItems}
          value={selectedEffortValue}
          onValueChange={handleEffortChange}
          disabled={disabled}
        >
          <SelectTrigger
            aria-label={t("reasoningEffort")}
            size="sm"
            className={cn(triggerClass, "max-w-36 min-w-0")}
            title={t("reasoningEffort")}
          >
            <HugeiconsIcon
              icon={AiBrain01Icon}
              strokeWidth={2}
              className="size-3.5 shrink-0 text-muted-foreground/80"
              aria-hidden="true"
            />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {effortItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </fieldset>
  );
}
