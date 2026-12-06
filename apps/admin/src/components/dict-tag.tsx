import { DictBadge, type DictBadgeVariant } from "@workspace/ui/components/dict-badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { cn } from "@workspace/ui/lib/utils";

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
  if (isLoading && items.length === 0) {
    return (
      <DictBadge
        aria-busy="true"
        className={className ? `animate-pulse ${className}` : "animate-pulse"}
        data-loading="true"
        variant="secondary"
      >
        {fallback ?? (value || "加载中...")}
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
  disabled?: boolean;
  size?: "sm" | "default";
  className?: string;
}

export function DictSelect({
  code,
  value,
  onChange,
  includeAll = false,
  allLabel = "全部",
  placeholder,
  id,
  ariaLabel,
  disabled = false,
  size = "default",
  className,
}: DictSelectProps) {
  const { items, map, isLoading } = useDict(code);
  const hasUnknownSelectedValue = value !== "" && !map.has(value);

  const selectItems: Array<{ value: string; label: string }> = [];
  if (includeAll) {
    selectItems.push({ value: DICT_SELECT_ALL_VALUE, label: allLabel });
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
        aria-label={ariaLabel}
        className={cn("w-full rounded-lg border-input bg-background text-xs", className)}
        id={id}
        size={size}
      >
        <SelectValue placeholder={placeholder ?? (includeAll ? allLabel : "请选择")} />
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
