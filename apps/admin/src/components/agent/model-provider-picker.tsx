import { ApiGatewayIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxEmpty,
} from "@workspace/ui/components/combobox";
import { Field, FieldLabel } from "@workspace/ui/components/field";
import { InputGroupAddon } from "@workspace/ui/components/input-group";
import { useId } from "react";
import { useTranslations } from "use-intl";

import { type ModelCatalog, useProviderName } from "./model-catalog";
import { providerLogos } from "./model-provider-icons";

export function ProviderMark({
  id,
  compact,
  size,
}: {
  id: string;
  compact?: boolean;
  size?: "sm";
}) {
  const logo = providerLogos.get(id);
  const box = compact
    ? "size-4"
    : size === "sm"
      ? "size-5 rounded-[5px] bg-muted text-foreground"
      : "size-6 rounded-md bg-muted text-foreground";
  const imageSize = compact ? "size-3.5" : size === "sm" ? "size-4" : "size-[18px]";
  return (
    <span aria-hidden className={`inline-flex shrink-0 items-center justify-center ${box}`}>
      {logo ? (
        <>
          <img
            src={logo.src}
            alt=""
            className={`${imageSize} object-contain ${logo.darkSrc ? "dark:hidden" : logo.monochrome ? "dark:invert" : ""}`}
          />
          {logo.darkSrc ? (
            <img
              src={logo.darkSrc}
              alt=""
              className={`${imageSize} hidden object-contain dark:block`}
            />
          ) : null}
        </>
      ) : (
        <HugeiconsIcon icon={ApiGatewayIcon} className={imageSize} />
      )}
    </span>
  );
}

export function ModelProviderPicker({
  providers,
  value,
  onValueChange,
}: {
  providers: ModelCatalog["providers"];
  value: string;
  onValueChange: (id: string) => void;
}) {
  const t = useTranslations("agent.models");
  const name = useProviderName();
  const id = useId();
  const items = providers.map(({ id }) => ({ value: id, label: name(id) }));
  return (
    <Field className="min-w-0 gap-1.5">
      <FieldLabel htmlFor={id}>{t("provider")}</FieldLabel>
      <Combobox<string>
        items={items}
        value={value}
        onValueChange={(next, details) => {
          if (!next) {
            details.cancel();
            return;
          }
          if (next !== value) onValueChange(next);
        }}
      >
        <div id={`${id}-anchor`}>
          <ComboboxInput
            id={id}
            className="w-full border-input bg-background shadow-xs"
            placeholder={t("searchProvider")}
          >
            <InputGroupAddon align="inline-start" className="pl-2">
              <ProviderMark id={value} size="sm" />
            </InputGroupAddon>
          </ComboboxInput>
        </div>
        <ComboboxContent
          anchor={`[id="${id}-anchor"] > [data-slot="input-group"]`}
          className="data-[chips=true]:min-w-[min(24rem,calc(100vw-4rem))]"
        >
          <ComboboxList className="max-h-[min(17rem,var(--combobox-list-available-height))]">
            {providers.map((provider) => {
              const label = name(provider.id);
              const kind = providerLogos.get(provider.id)?.kind ?? "endpoint";
              return (
                <ComboboxItem
                  key={provider.id}
                  label={label}
                  aria-label={label}
                  value={provider.id}
                >
                  <ProviderMark id={provider.id} />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{label}</span>
                    <span className="block text-xs whitespace-normal text-muted-foreground">
                      {t(kind)} · {provider.types.map((type) => t(type)).join(" / ")}
                    </span>
                  </span>
                </ComboboxItem>
              );
            })}
          </ComboboxList>
          <ComboboxEmpty>{t("noProvider")}</ComboboxEmpty>
        </ComboboxContent>
      </Combobox>
    </Field>
  );
}
