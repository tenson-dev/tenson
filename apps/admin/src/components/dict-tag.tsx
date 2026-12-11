import { DictBadge, type DictBadgeVariant } from "@workspace/ui/blocks/dict-badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { useUiLabels } from "@workspace/ui/lib/labels";
import { cn } from "@workspace/ui/lib/utils";
import { useTranslations } from "use-intl";

import { type DictPublicItem, useDict } from "../lib/dict";

const DICT_SELECT_ALL_VALUE = "__all__";

export interface DictTagViewProps {
  items: readonly DictPublicItem[];
  itemMap?: ReadonlyMap<string, DictPublicItem>;
  value: string | null | undefined;
  isLoading?: boolean;
  fallback?: string;
  className?: string;
}

/**
 * Pure presentation layer for `<DictTag/>`, separated so component tests can assert
 * valid translation, unknown-value fallback, and loading states deterministically.
 */
export function DictTagView({
  items,
  itemMap,
  value,
  isLoading = false,
  fallback,
  className,
}: DictTagViewProps) {
  const { loading } = useUiLabels("state", {});
  if (isLoading && items.length === 0) {
    return (
      <DictBadge
        aria-busy="true"
        className={className ? `animate-pulse ${className}` : "animate-pulse"}
        data-loading="true"
        variant="secondary"
      >
        {fallback ?? (value || loading)}
      </DictBadge>
    );
  }

  const matched =
    value != null
      ? itemMap
        ? itemMap.get(value)
        : items.find((item) => item.value === value)
      : undefined;
  if (matched) {
    return (
      <DictBadge className={className} variant={matched.tagVariant as DictBadgeVariant}>
        {matched.label}
      </DictBadge>
    );
  }

  return (
    <DictBadge className={className} variant="secondary">
      {fallback ?? (value && value.length > 0 ? value : "-")}
    </DictBadge>
  );
}

export interface DictTagProps {
  code: string;
  value: string | null | undefined;
  fallback?: string;
  className?: string;
}

export function DictTag({ code, value, fallback, className }: DictTagProps) {
  const { items, map, isLoading } = useDict(code);
  return (
    <DictTagView
      className={className}
      fallback={fallback}
      isLoading={isLoading}
      itemMap={map}
      items={items}
      value={value}
    />
  );
}

export interface DictSelectProps {
  code: string;
  value: string;
  onChange: (value: string) => void;
  includeAll?: boolean;
  allLabel?: string;
  placeholder?: string;
  id?: string;
  ariaLabel?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  "aria-labelledby"?: string;
  disabled?: boolean;
  size?: "sm" | "default";
  className?: string;
}

export function DictSelect({
  code,
  value,
  onChange,
  includeAll = false,
  allLabel,
  placeholder,
  id,
  ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "aria-labelledby": ariaLabelledBy,
  disabled = false,
  size = "default",
  className,
}: DictSelectProps) {
  const t = useTranslations("shell");
  const all = allLabel ?? t("filterAll");
  const { items, map, isLoading } = useDict(code);
  const hasUnknownSelectedValue = value !== "" && !map.has(value);

  const selectItems: Array<{ value: string; label: string }> = [];
  if (includeAll) {
    selectItems.push({ value: DICT_SELECT_ALL_VALUE, label: all });
  }
  if (hasUnknownSelectedValue) {
    selectItems.push({ value, label: value });
  }
  for (const item of items) {
    selectItems.push({ value: item.value, label: item.label });
  }

  const resolvedValue = value === "" ? (includeAll ? DICT_SELECT_ALL_VALUE : null) : value;

  return (
    <Select<string>
      disabled={disabled || (isLoading && items.length === 0)}
      items={selectItems}
      onValueChange={(next) => {
        onChange(next === null || next === DICT_SELECT_ALL_VALUE ? "" : next);
      }}
      value={resolvedValue}
    >
      <SelectTrigger
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={cn("w-full text-xs", className)}
        id={id}
        size={size}
      >
        <SelectValue placeholder={placeholder ?? (includeAll ? all : t("chooseOption"))} />
      </SelectTrigger>
      <SelectContent>
        {selectItems.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
