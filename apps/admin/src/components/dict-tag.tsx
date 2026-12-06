import { DictBadge, type DictBadgeVariant } from "@workspace/ui/components/dict-badge";

import { type DictPublicItem, useDict } from "../lib/dict";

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
  className = "h-8 rounded-lg border border-input bg-background px-2 text-xs",
}: DictSelectProps) {
  const { items, map, isLoading } = useDict(code);
  const hasUnknownSelectedValue = value !== "" && !map.has(value);

  return (
    <select
      aria-label={ariaLabel}
      className={className}
      disabled={disabled || (isLoading && items.length === 0)}
      id={id}
      onChange={(event) => onChange(event.target.value)}
      value={value}
    >
      {includeAll ? <option value="">{allLabel}</option> : null}
      {!includeAll && placeholder ? <option value="">{placeholder}</option> : null}
      {hasUnknownSelectedValue ? <option value={value}>{value}</option> : null}
      {items.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  );
}
