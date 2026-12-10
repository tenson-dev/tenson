"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@workspace/ui/components/combobox";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@workspace/ui/components/input-group";
import { cn } from "cn";
import {
  type ComponentPropsWithRef,
  type ComponentType,
  type RefObject,
  type SVGProps,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactPhoneInput, {
  type Country,
  getCountryCallingCode,
  parsePhoneNumber,
  type Props as ReactPhoneInputProps,
} from "react-phone-number-input";
import flags from "react-phone-number-input/flags";
import en from "react-phone-number-input/locale/en";
import ja from "react-phone-number-input/locale/ja";
import zh from "react-phone-number-input/locale/zh";

import { uiLanguage, useUiLocale } from "../lib/locale";

const messages = {
  zh: {
    labels: { ...zh, country: "国家/地区区号" },
    search: "搜索国家、地区或区号",
    empty: "未找到国家或地区",
  },
  en: {
    labels: { ...en, country: "Country calling code" },
    search: "Search countries, regions, or calling codes",
    empty: "No matching countries or regions",
  },
  ja: {
    labels: { ...ja, country: "国・地域の国番号" },
    search: "国・地域または国番号を検索",
    empty: "一致する国・地域がありません",
  },
};

type NativeInputProps = ComponentPropsWithRef<"input">;

export type PhoneInputProps = Omit<
  NativeInputProps,
  "defaultValue" | "onChange" | "type" | "value"
> & {
  defaultCountry: Country;
  locale?: string;
  showFlags?: boolean;
  value: string | null;
  onValueChange: (value: string | null) => void;
};

// The library forwards its ref to the input even though its types describe a class component.
const NumberInput = ReactPhoneInput as ComponentType<ReactPhoneInputProps<NativeInputProps>>;

interface CountryOption {
  label: string;
  value: Country;
}

interface CallingCodeOption {
  country: Country;
  label: string;
  callingCode: string;
}

interface CallingCodeItem {
  label: string;
  value: CallingCodeOption;
}

interface CountryPickerProps {
  "aria-label": string;
  value?: Country;
  options: CountryOption[];
  onChange: (country: Country) => void;
  disabled?: boolean;
  readOnly?: boolean;
  search: string;
  empty: string;
  showFlags: boolean;
}

const COUNTRY_OPTION_HEIGHT = 36;
const COUNTRY_LIST_PADDING = 6;

function callingCodeOptionLabel(option: CallingCodeOption) {
  return `${option.label} ${option.callingCode}`;
}

function CountryFlag({ country }: { country: Country }) {
  const Flag: ComponentType<SVGProps<SVGSVGElement> & { title: string }> | undefined =
    flags[country];
  return (
    Flag && (
      <Flag
        aria-hidden="true"
        className="aspect-3/2 size-auto h-3.5 shrink-0 rounded-xs"
        data-slot="phone-input-country-flag"
        title=""
      />
    )
  );
}

function CountryOptionRows({
  matches,
  scrollElement,
  highlightedIndex,
  open,
  showFlags,
  visibleMatches,
}: {
  matches: CallingCodeItem[];
  scrollElement: HTMLDivElement | null;
  highlightedIndex: number;
  open: boolean;
  showFlags: boolean;
  visibleMatches: RefObject<CallingCodeItem[]>;
}) {
  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns an imperative virtualizer instance.
  const virtualizer = useVirtualizer({
    count: matches.length,
    estimateSize: () => COUNTRY_OPTION_HEIGHT,
    getItemKey: (index) => matches[index]?.value.country ?? index,
    getScrollElement: () => scrollElement,
    initialRect: { height: COUNTRY_OPTION_HEIGHT * 7, width: 0 },
    overscan: 3,
    paddingStart: COUNTRY_LIST_PADDING,
    paddingEnd: COUNTRY_LIST_PADDING,
    scrollPaddingStart: COUNTRY_LIST_PADDING,
    scrollPaddingEnd: COUNTRY_LIST_PADDING,
    useFlushSync: false,
  });

  useLayoutEffect(() => {
    if (open) visibleMatches.current = matches;
  }, [matches, open, visibleMatches]);

  useLayoutEffect(() => {
    // Combobox can highlight a match before that row is mounted.
    if (open && highlightedIndex >= 0) virtualizer.scrollToIndex(highlightedIndex);
  }, [highlightedIndex, matches.length, open, scrollElement, virtualizer]);

  return (
    <div className="relative" style={{ height: matches.length ? virtualizer.getTotalSize() : 0 }}>
      {virtualizer.getVirtualItems().map((row) => {
        const item = matches[row.index];
        if (!item) return null;
        const option = item.value;
        return (
          <ComboboxItem
            // Keep the selection mark with the country name so the codes use the row's right padding.
            className="absolute inset-x-0 px-3 py-0 *:data-[slot=combobox-item-indicator]:static *:data-[slot=combobox-item-indicator]:shrink-0"
            index={row.index}
            key={row.key}
            label={item.label}
            style={{ height: row.size, top: row.start }}
            value={option}
          >
            {showFlags && <CountryFlag country={option.country} />}
            <span className="min-w-0 truncate" title={option.label}>
              {option.label}
            </span>
            <span className="order-last ms-auto shrink-0 text-muted-foreground tabular-nums">
              {option.callingCode}
            </span>
          </ComboboxItem>
        );
      })}
    </div>
  );
}

function CountryPicker({
  "aria-label": label,
  value,
  options,
  onChange,
  disabled,
  readOnly,
  search,
  empty,
  showFlags,
}: CountryPickerProps) {
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [query, setQuery] = useState("");
  const [closingItems, setClosingItems] = useState<CallingCodeItem[] | null>(null);
  const visibleMatches = useRef<CallingCodeItem[]>([]);
  const setFieldAnchor = useCallback((trigger: HTMLButtonElement | null) => {
    // The list aligns to the full phone field, including the number input.
    setAnchor(trigger?.closest<HTMLDivElement>('[data-slot="input-group"]') ?? null);
  }, []);
  const items = useMemo(
    () =>
      options.map(({ label, value: country }) => {
        const option = {
          country,
          label,
          callingCode: `+${getCountryCallingCode(country)}`,
        };
        return { value: option, label: callingCodeOptionLabel(option) };
      }),
    [options],
  );
  const selected = items.find((item) => item.value.country === value)?.value ?? null;

  return (
    <InputGroupAddon className="h-full border-e py-0 pe-1.5">
      <Combobox<CallingCodeOption>
        autoHighlight
        disabled={disabled}
        itemToLabel={callingCodeOptionLabel}
        itemToValue={(option) => option.country}
        items={closingItems ?? items}
        onHighlight={(_, { index }) => setHighlightedIndex(index)}
        onOpenChange={(open) => {
          if (open) setQuery("");
          // The SDK stops filtering once closed, while the popup is still fading out.
          setClosingItems(open ? null : visibleMatches.current);
        }}
        onOpenChangeComplete={(open) => {
          if (!open) setClosingItems(null);
        }}
        onQueryChange={(next, { reason }) => {
          // The trigger shows the selection, so only text edits should update the popup's search.
          if (reason !== "input-change") return;
          setQuery(next);
          scrollElement?.scrollTo(0, 0);
        }}
        onValueChange={(option, details) => {
          // Clearing the search can request a null selection. The phone field always uses a country.
          if (!option) {
            details.cancel();
            return;
          }
          onChange(option.country);
        }}
        query={query}
        readOnly={readOnly}
        value={selected}
      >
        <ComboboxTrigger
          aria-label={selected ? `${label} ${callingCodeOptionLabel(selected)}` : label}
          ref={setFieldAnchor}
          render={<InputGroupButton size="xs" variant="ghost" />}
          title={selected?.label}
        >
          {showFlags && selected && <CountryFlag country={selected.country} />}
          {value && <span className="text-muted-foreground">{value}</span>}
          <span className="tabular-nums">{selected?.callingCode ?? label}</span>
        </ComboboxTrigger>
        <ComboboxContent anchor={anchor} className="flex min-w-0 flex-col">
          <ComboboxInput
            aria-label={search}
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- Focus follows opening the country picker.
            autoFocus
            className="shrink-0"
            placeholder={search}
            showTrigger={false}
          />
          <ComboboxEmpty>{empty}</ComboboxEmpty>
          <ComboboxList
            className="max-h-63 min-h-0 py-0"
            ref={setScrollElement}
            render={(props, state) => (
              <div {...props}>
                <CountryOptionRows
                  highlightedIndex={highlightedIndex}
                  matches={state.items as CallingCodeItem[]}
                  open={state.open}
                  scrollElement={scrollElement}
                  showFlags={showFlags}
                  visibleMatches={visibleMatches}
                />
              </div>
            )}
          />
        </ComboboxContent>
      </Combobox>
    </InputGroupAddon>
  );
}

export function PhoneInput({
  className,
  disabled,
  form,
  locale,
  name,
  onPaste,
  onValueChange,
  showFlags = false,
  value,
  ...props
}: PhoneInputProps) {
  const currentLocale = useUiLocale(locale);
  const { labels, search, empty } = messages[uiLanguage(currentLocale)];

  return (
    <>
      <NumberInput
        {...props}
        addInternationalOption={false}
        className={cn("border-input bg-background shadow-xs", className)}
        containerComponent={InputGroup}
        countrySelectComponent={CountryPicker}
        countrySelectProps={{ search, empty, showFlags }}
        disabled={disabled}
        form={form}
        inputComponent={InputGroupInput}
        international={false}
        labels={labels}
        locales={currentLocale}
        onChange={(next) => onValueChange(next ?? null)}
        onPaste={(event) => {
          onPaste?.(event);
          const pasted = event.clipboardData.getData("text/plain").trim();
          if (event.defaultPrevented || event.currentTarget.readOnly || !pasted.startsWith("+")) {
            return;
          }

          // National mode strips the leading "+" before it can identify a different country.
          const phone = parsePhoneNumber(pasted, { extract: false });
          if (!phone) return;
          event.preventDefault();
          onValueChange(phone.number);
        }}
        value={value ?? undefined}
      />
      {/* Submit the full number even though the visible input displays its national form. */}
      {name && (
        <input disabled={disabled} form={form} name={name} type="hidden" value={value ?? ""} />
      )}
    </>
  );
}
