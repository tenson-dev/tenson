"use client";

import { Calendar03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { clampDate, isISODate, todayDate } from "@ui-sdk/react/date";
import { Listbox, ListboxItem } from "@ui-sdk/react/listbox";
import { cn } from "cn";
import { type ComponentProps, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { Calendar } from "../components/calendar";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "../components/input-group";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "../components/popover";
import { ScrollArea } from "../components/scroll-area";
import { type UiLanguage, uiLanguage, useUiLocale } from "../lib/locale";

const dateTimeLabels = {
  zh: {
    open: "打开日期时间选择器",
    invalid: (format: string) => `请输入有效日期时间（${format}），并确认在允许范围内。`,
    hours: "小时",
    minutes: "分钟",
    seconds: "秒",
    previous: "上个月",
    next: "下个月",
    clear: "清空",
    now: "此刻",
  },
  en: {
    open: "Open date and time picker",
    invalid: (format: string) =>
      `Enter a valid date and time in ${format} within the allowed range.`,
    hours: "Hours",
    minutes: "Minutes",
    seconds: "Seconds",
    previous: "Previous month",
    next: "Next month",
    clear: "Clear",
    now: "Now",
  },
  ja: {
    open: "日時選択を開く",
    invalid: (format: string) => `有効範囲内の日時を ${format} 形式で入力してください。`,
    hours: "時",
    minutes: "分",
    seconds: "秒",
    previous: "前の月",
    next: "次の月",
    clear: "クリア",
    now: "現在",
  },
} satisfies Record<UiLanguage, Record<string, string | ((format: string) => string)>>;

export type DateTimePickerLabels = (typeof dateTimeLabels)["en"];

export type DateTimePickerProps = Pick<
  ComponentProps<"input">,
  | "id"
  | "name"
  | "form"
  | "className"
  | "required"
  | "disabled"
  | "readOnly"
  | "aria-label"
  | "aria-labelledby"
  | "aria-describedby"
  | "aria-invalid"
> & {
  locale?: string;
  labels?: Partial<DateTimePickerLabels>;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  min?: string;
  max?: string;
  showSeconds?: boolean;
};

type Entry = { value: string; text: string };
type DateTime = { date: string; time: string; iso: string; timestamp: number };
type TimeBounds = { min?: string; max?: string };
type TimeInterval = { min: string; max: string };

const dateTimePattern = /^(\d{4}-\d{2}-\d{2})(?:[T ]((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d))?)?$/;
const timeFormats = {
  minute: new Intl.DateTimeFormat("en-GB", { hourCycle: "h23", timeStyle: "short" }),
  second: new Intl.DateTimeFormat("en-GB", { hourCycle: "h23", timeStyle: "medium" }),
};

const timeOptions = (count: number) =>
  Array.from({ length: count }, (_, index) => String(index).padStart(2, "0"));
const hours = timeOptions(24);
const minutesAndSeconds = timeOptions(60);

function createDateTime(date: string, time: string): DateTime {
  const iso = `${date}T${time}`;
  // 日期时间字符串按本地时间整体解析，保持夏令时切换时的比较语义。
  return { date, time, iso, timestamp: Date.parse(iso) };
}

function parseDateTime(raw: string, showSeconds: boolean) {
  const [, date, time, second] = dateTimePattern.exec(raw) ?? [];
  if (!isISODate(date) || !time || showSeconds !== (second !== undefined)) return undefined;
  return createDateTime(date, second === undefined ? time : `${time}:${second}`);
}

function parseBound(raw: string | undefined, showSeconds: boolean, edge: "min" | "max") {
  const [, date, time, second] = dateTimePattern.exec(raw ?? "") ?? [];
  if (!isISODate(date)) return undefined;

  const minutes = time ?? (edge === "min" ? "00:00" : "23:59");
  const seconds = second ?? (edge === "min" ? "00" : "59");
  return createDateTime(date, showSeconds ? `${minutes}:${seconds}` : minutes);
}

function isWithinBounds(dateTime: DateTime, min: DateTime | undefined, max: DateTime | undefined) {
  return (
    (!min || dateTime.timestamp >= min.timestamp) && (!max || dateTime.timestamp <= max.timestamp)
  );
}

function getInitialEntry(raw: string, showSeconds: boolean): Entry {
  const parsed = parseDateTime(raw, showSeconds);
  return parsed
    ? { value: parsed.iso, text: `${parsed.date} ${parsed.time}` }
    : { value: "", text: raw };
}

function getCurrentDateTime(showSeconds: boolean) {
  return createDateTime(todayDate(), timeFormats[showSeconds ? "second" : "minute"].format());
}

function getDayBounds(
  date: string,
  min: DateTime | undefined,
  max: DateTime | undefined,
): TimeBounds {
  return {
    min: min?.date === date ? min.time : undefined,
    max: max?.date === date ? max.time : undefined,
  };
}

function hourInterval(hour: string, showSeconds: boolean): TimeInterval {
  return showSeconds
    ? { min: `${hour}:00:00`, max: `${hour}:59:59` }
    : { min: `${hour}:00`, max: `${hour}:59` };
}

function minuteInterval(hour: string, minute: string, showSeconds: boolean): TimeInterval {
  const time = `${hour}:${minute}`;
  return showSeconds ? { min: `${time}:00`, max: `${time}:59` } : { min: time, max: time };
}

function intersects(interval: TimeInterval, bounds: TimeBounds) {
  return (!bounds.min || interval.max >= bounds.min) && (!bounds.max || interval.min <= bounds.max);
}

function clampTime(time: string, bounds: TimeBounds) {
  if (bounds.min && time < bounds.min) return bounds.min;
  if (bounds.max && time > bounds.max) return bounds.max;
  return time;
}

export function DateTimePicker({
  locale,
  labels,
  value,
  defaultValue = "",
  onValueChange,
  min,
  max,
  name,
  form,
  className,
  disabled,
  readOnly,
  showSeconds = false,
  "aria-invalid": ariaInvalid,
  ...props
}: DateTimePickerProps) {
  const initialValue = value ?? defaultValue;
  const [entry, setEntry] = useState(() => getInitialEntry(initialValue, showSeconds));
  const [open, setOpen] = useState(false);
  const [nowSnapshot, setNowSnapshot] = useState<ReturnType<typeof getCurrentDateTime> | null>(
    null,
  );
  const inputRef = useRef<HTMLInputElement>(null);

  if (value !== undefined) {
    const nextEntry = getInitialEntry(value, showSeconds);
    // 提交值一致时保留正在编辑的文本，避免父级回传的格式化值重置输入。
    if (entry.value !== nextEntry.value) setEntry(nextEntry);
  }

  const parsed = parseDateTime(entry.text, showSeconds);
  const minBound = parseBound(min, showSeconds, "min");
  const maxBound = parseBound(max, showSeconds, "max");
  const fallbackDate = minBound?.date ?? maxBound?.date ?? "1970-01-01";
  const activeDate =
    parsed?.date ??
    (nowSnapshot ? clampDate(nowSnapshot.date, minBound?.date, maxBound?.date) : fallbackDate);
  const bounds = getDayBounds(activeDate, minBound, maxBound);
  const [activeHour, activeMinute, activeSecond] = parsed?.time.split(":") ?? [];
  const placeholder = showSeconds ? "YYYY-MM-DD HH:mm:ss" : "YYYY-MM-DD HH:mm";
  const currentLocale = useUiLocale(locale);
  const text = { ...dateTimeLabels[uiLanguage(currentLocale)], ...labels };
  const invalid = entry.text !== "" && (!parsed || !isWithinBounds(parsed, minBound, maxBound));
  const error = invalid ? text.invalid(placeholder) : "";
  const interactionDisabled = disabled || readOnly;

  useEffect(() => {
    inputRef.current?.setCustomValidity(error);
  }, [error]);

  useEffect(() => {
    const owner = inputRef.current?.form;
    const reset = () => {
      setEntry(getInitialEntry(initialValue, showSeconds));
      setOpen(false);
    };
    owner?.addEventListener("reset", reset);
    return () => owner?.removeEventListener("reset", reset);
  }, [form, initialValue, showSeconds]);

  function update(next: Entry) {
    setEntry(next);
    if (next.value !== entry.value) onValueChange?.(next.value);
  }

  function commitText(nextText: string) {
    update({ value: parseDateTime(nextText, showSeconds)?.iso ?? "", text: nextText });
  }

  function commitDateTime(date: string, time: string) {
    update({ value: `${date}T${time}`, text: `${date} ${time}` });
  }

  function hourForMinute(minute: string) {
    const candidates = activeHour === undefined ? hours : [activeHour];
    return candidates.find((hour) => intersects(minuteInterval(hour, minute, showSeconds), bounds));
  }

  function timeForSecond(second: string) {
    const hourCandidates = activeHour === undefined ? hours : [activeHour];
    const minuteCandidates = activeMinute === undefined ? minutesAndSeconds : [activeMinute];
    for (const hour of hourCandidates) {
      if (!intersects(hourInterval(hour, true), bounds)) continue;
      for (const minute of minuteCandidates) {
        const time = `${hour}:${minute}:${second}`;
        if (clampTime(time, bounds) === time) return time;
      }
    }
    return undefined;
  }

  function selectDate(date: string) {
    // 切换日期时保留已选时间，并将边界日的时间限制在允许范围内。
    const time = parsed?.time ?? (showSeconds ? "00:00:00" : "00:00");
    commitDateTime(date, clampTime(time, getDayBounds(date, minBound, maxBound)));
  }

  function selectHour(hour: string) {
    const time = `${hour}:${activeMinute ?? "00"}`;
    commitDateTime(
      activeDate,
      clampTime(showSeconds ? `${time}:${activeSecond ?? "00"}` : time, bounds),
    );
  }

  function selectMinute(minute: string) {
    const hour = hourForMinute(minute);
    if (hour === undefined) return;
    const time = `${hour}:${minute}`;
    commitDateTime(
      activeDate,
      clampTime(showSeconds ? `${time}:${activeSecond ?? "00"}` : time, bounds),
    );
  }

  function selectSecond(second: string) {
    const time = timeForSecond(second);
    if (time !== undefined) commitDateTime(activeDate, time);
  }

  function selectNow() {
    const current = getCurrentDateTime(showSeconds);
    if (!isWithinBounds(current, minBound, maxBound)) return;
    commitDateTime(current.date, current.time);
    setOpen(false);
  }

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      setNowSnapshot(getCurrentDateTime(showSeconds));
    }
    setOpen(nextOpen);
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <InputGroup className={cn(showSeconds ? "min-w-52" : "min-w-44", className)}>
        <InputGroupInput
          {...props}
          ref={inputRef}
          form={form}
          value={entry.text}
          onValueChange={commitText}
          placeholder={placeholder}
          autoComplete="off"
          disabled={disabled}
          readOnly={readOnly}
          aria-invalid={invalid || ariaInvalid}
          className="tabular-nums"
        />
        <InputGroupAddon align="inline-end">
          <PopoverTrigger
            render={<InputGroupButton size="icon-xs" />}
            aria-label={text.open}
            disabled={interactionDisabled}
          >
            <HugeiconsIcon icon={Calendar03Icon} aria-hidden="true" />
          </PopoverTrigger>
        </InputGroupAddon>
        {name && (
          <input type="hidden" name={name} form={form} value={entry.value} disabled={disabled} />
        )}
      </InputGroup>
      {/* Portal 内的点击仍沿 React 组件树冒泡，弹层在附加区外保留选项焦点。 */}
      <PopoverContent
        align="end"
        className="w-auto gap-0 overflow-hidden p-0"
        initialFocus='[data-slot="calendar-day"][tabindex="0"]'
      >
        <PopoverTitle className="sr-only">{text.open}</PopoverTitle>
        <div className="flex flex-col sm:flex-row">
          <Calendar
            mode="single"
            locale={currentLocale}
            previousLabel={text.previous}
            nextLabel={text.next}
            value={parsed?.date ?? null}
            defaultMonth={(parsed?.date ?? minBound?.date ?? maxBound?.date)?.slice(0, 7)}
            min={minBound?.date}
            max={maxBound?.date}
            disabled={interactionDisabled}
            onValueChange={(date) => {
              if (typeof date === "string") selectDate(date);
            }}
          />
          <div
            className={cn(
              "grid divide-x divide-border border-t border-border sm:border-t-0 sm:border-l",
              showSeconds ? "grid-cols-3 sm:w-44" : "grid-cols-2 sm:w-32",
            )}
          >
            <TimeColumn
              label={text.hours}
              value={activeHour}
              options={hours}
              disabled={interactionDisabled}
              isDisabled={(hour) => !intersects(hourInterval(hour, showSeconds), bounds)}
              onSelect={selectHour}
            />
            <TimeColumn
              label={text.minutes}
              value={activeMinute}
              options={minutesAndSeconds}
              disabled={interactionDisabled}
              isDisabled={(minute) => hourForMinute(minute) === undefined}
              onSelect={selectMinute}
            />
            {showSeconds && (
              <TimeColumn
                label={text.seconds}
                value={activeSecond}
                options={minutesAndSeconds}
                disabled={interactionDisabled}
                isDisabled={(second) => timeForSecond(second) === undefined}
                onSelect={selectSecond}
              />
            )}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border px-2 py-1.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={entry.text === "" || interactionDisabled}
            onClick={() => commitText("")}
          >
            {text.clear}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={
              interactionDisabled ||
              (nowSnapshot !== null && !isWithinBounds(nowSnapshot, minBound, maxBound))
            }
            onClick={selectNow}
          >
            {text.now}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function TimeColumn({
  label,
  value,
  options,
  disabled,
  isDisabled,
  onSelect,
}: {
  label: string;
  value: string | undefined;
  options: string[];
  disabled?: boolean;
  isDisabled: (option: string) => boolean;
  onSelect: (option: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      <div className="border-b border-border px-2 py-1.5 text-center text-xs font-medium text-muted-foreground select-none">
        {label}
      </div>
      {/* 列表与 ScrollArea 共用视口，键盘焦点和选中项由 Listbox 滚动到可见位置。 */}
      <ScrollArea
        className="h-44 sm:h-60"
        viewportRender={
          <Listbox<string>
            activation="manual"
            aria-label={label}
            className="flex flex-col gap-0.5 overscroll-contain p-1 pe-3"
            disabled={disabled}
            loop
            value={value ?? null}
            onValueChange={(next) => {
              if (next !== null) onSelect(next);
            }}
          />
        }
      >
        {options.map((option) => (
          <ListboxItem
            key={option}
            value={option}
            disabled={isDisabled(option)}
            className="flex h-7 shrink-0 items-center justify-center rounded-md text-sm tabular-nums select-none not-aria-selected:hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-foreground aria-selected:bg-primary aria-selected:text-primary-foreground aria-selected:focus-visible:outline-primary-foreground data-disabled:pointer-events-none data-disabled:opacity-35"
          >
            {option}
          </ListboxItem>
        ))}
      </ScrollArea>
    </div>
  );
}
