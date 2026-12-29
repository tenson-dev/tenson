"use client";

import { Calendar03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { clampDate, isISODate, todayDate } from "@ui-sdk/react/date";
import { Listbox, ListboxItem } from "@ui-sdk/react/listbox";
import { cn } from "cn";
import {
  type ComponentProps,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { Button, buttonVariants } from "../components/button";
import { Calendar } from "../components/calendar";
import {
  InputGroup,
  InputGroupAddon,
  inputGroupButtonVariants,
  InputGroupInput,
} from "../components/input-group";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "../components/popover";
import { ScrollArea } from "../components/scroll-area";
import { type UiLanguage, uiLanguage, useUiLocale } from "../lib/locale";

const dateTimeLabels = {
  zh: {
    open: "打开日期时间选择器",
    invalid: (format: string) => `请输入有效日期时间（例如 ${format}），并确认在允许范围内。`,
    hours: "小时",
    minutes: "分钟",
    seconds: "秒",
    clear: "清空",
    now: "此刻",
  },
  en: {
    open: "Open date and time picker",
    invalid: (format: string) =>
      `Enter a valid date and time (for example, ${format}) within the allowed range.`,
    hours: "Hours",
    minutes: "Minutes",
    seconds: "Seconds",
    clear: "Clear",
    now: "Now",
  },
  ja: {
    open: "日時選択を開く",
    invalid: (format: string) => `有効範囲内の日時を入力してください（例：${format}）。`,
    hours: "時",
    minutes: "分",
    seconds: "秒",
    clear: "クリア",
    now: "現在",
  },
} satisfies Record<UiLanguage, Record<string, string | ((format: string) => string)>>;

export type DateTimePickerLabels = (typeof dateTimeLabels)["en"] & {
  previous: string;
  next: string;
};

export type DateTimePickerHourCycle = "auto" | "h12" | "h23";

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
  /** Optional IANA time zone (e.g. `"Asia/Tokyo"`, `"America/New_York"`). */
  timeZone?: string;
  /** Clock format: `"auto"` follows the active locale, or force `"h12"` / `"h23"`. */
  hourCycle?: DateTimePickerHourCycle;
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

const isoDateTimePattern =
  /^(\d{4}-\d{2}-\d{2})(?:[T ]((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d))?)?$/;
const slashDateTimePattern =
  /^(\d{4})\/(\d{1,2})\/(\d{1,2})[\s,]+(?:(AM|PM|上午|下午|午前|午後)\s*)?(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM|上午|下午|午前|午後))?$/i;
const usDateTimePattern =
  /^(\d{1,2})\/(\d{1,2})\/(\d{4})[\s,]+(?:(AM|PM|上午|下午|午前|午後)\s*)?(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM|上午|下午|午前|午後))?$/i;

const timeOptions = (count: number) =>
  Array.from({ length: count }, (_, index) => String(index).padStart(2, "0"));
const hours = timeOptions(24);
const minutesAndSeconds = timeOptions(60);

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function resolveHourCycle(locale: string, hourCycle: DateTimePickerHourCycle): "h12" | "h23" {
  if (hourCycle !== "auto") return hourCycle;
  try {
    const resolved = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions()
      .hourCycle;
    return resolved === "h11" || resolved === "h12" ? "h12" : "h23";
  } catch {
    return "h23";
  }
}

function formatLocalizedDateTime(
  dateTime: DateTime,
  locale: string,
  showSeconds: boolean,
  hourCycle: "h12" | "h23",
): string {
  const [year, month, day] = dateTime.date.split("-").map(Number);
  const [hour, minute, second = 0] = dateTime.time.split(":").map(Number);
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined
  ) {
    throw new RangeError("Incomplete date and time");
  }
  const utcWallClock = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: hourCycle === "h12" ? "numeric" : "2-digit",
    minute: "2-digit",
    ...(showSeconds ? { second: "2-digit" } : {}),
    hourCycle,
    timeZone: "UTC",
  }).format(utcWallClock);
}

function formatHourOption(hour: string, locale: string, hourCycle: "h12" | "h23"): string {
  if (hourCycle === "h23") return hour;
  const numericHour = Number(hour);
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    hourCycle: "h12",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2026, 0, 1, numericHour, 0, 0)));
}

function createDateTime(date: string, time: string): DateTime {
  const iso = `${date}T${time}`;
  return { date, time, iso, timestamp: Date.parse(iso) };
}

function to24Hour(rawHour: number, meridiem: string | undefined): number | null {
  if (!meridiem) {
    return rawHour >= 0 && rawHour <= 23 ? rawHour : null;
  }
  const normalized = meridiem.toUpperCase();
  const isAm = normalized === "AM" || meridiem === "上午" || meridiem === "午前";
  const isPm = normalized === "PM" || meridiem === "下午" || meridiem === "午後";
  if (!isAm && !isPm) return null;
  if (rawHour < 0 || rawHour > 12) return null;
  if (rawHour === 0) return isAm ? 0 : 12;
  if (isAm) return rawHour === 12 ? 0 : rawHour;
  return rawHour === 12 ? 12 : rawHour + 12;
}

function parseLocalizedMatch(
  year: string,
  month: string,
  day: string,
  prefixMeridiem: string | undefined,
  hour: string,
  min: string,
  sec: string | undefined,
  suffixMeridiem: string | undefined,
  showSeconds: boolean,
): DateTime | undefined {
  if (prefixMeridiem && suffixMeridiem) return undefined;
  if (showSeconds !== (sec !== undefined)) return undefined;
  const hour24 = to24Hour(Number(hour), prefixMeridiem ?? suffixMeridiem);
  const date = `${year}-${pad2(Number(month))}-${pad2(Number(day))}`;
  if (hour24 === null || !isISODate(date) || Number(min) > 59 || (sec && Number(sec) > 59)) {
    return undefined;
  }
  const time = showSeconds ? `${pad2(hour24)}:${min}:${sec}` : `${pad2(hour24)}:${min}`;
  return createDateTime(date, time);
}

function parseDateTime(raw: string, showSeconds: boolean): DateTime | undefined {
  const trimmed = raw.trim();
  const [, isoDate, isoTime, isoSecond] = isoDateTimePattern.exec(trimmed) ?? [];
  if (isISODate(isoDate) && isoTime) {
    if (showSeconds && isoSecond === undefined) return undefined;
    if (!showSeconds && isoSecond !== undefined) return undefined;
    return createDateTime(isoDate, isoSecond === undefined ? isoTime : `${isoTime}:${isoSecond}`);
  }

  const slashMatch = slashDateTimePattern.exec(trimmed);
  if (slashMatch) {
    const [, y, m, d, preMeridiem, h, min, sec, postMeridiem] = slashMatch;
    if (!y || !m || !d || !h || !min) return undefined;
    return parseLocalizedMatch(y, m, d, preMeridiem, h, min, sec, postMeridiem, showSeconds);
  }

  const usMatch = usDateTimePattern.exec(trimmed);
  if (usMatch) {
    const [, m, d, y, preMeridiem, h, min, sec, postMeridiem] = usMatch;
    if (!y || !m || !d || !h || !min) return undefined;
    return parseLocalizedMatch(y, m, d, preMeridiem, h, min, sec, postMeridiem, showSeconds);
  }

  return undefined;
}

function parseBound(raw: string | undefined, showSeconds: boolean, edge: "min" | "max") {
  const [, date, time, second] = isoDateTimePattern.exec(raw ?? "") ?? [];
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

function getInitialEntry(
  raw: string,
  showSeconds: boolean,
  locale: string,
  hourCycle: "h12" | "h23",
): Entry {
  const parsed = parseDateTime(raw, showSeconds);
  return parsed
    ? { value: parsed.iso, text: formatLocalizedDateTime(parsed, locale, showSeconds, hourCycle) }
    : { value: "", text: raw };
}

function getCurrentDateTime(showSeconds: boolean, timeZone?: string): DateTime {
  if (!timeZone) {
    const now = new Date();
    const time = showSeconds
      ? `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`
      : `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    return createDateTime(todayDate(), time);
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const byType = new Map(parts.map((part) => [part.type, part.value]));
  const date = `${byType.get("year")}-${byType.get("month")}-${byType.get("day")}`;
  const hh = byType.get("hour") === "24" ? "00" : (byType.get("hour") ?? "00");
  const mm = byType.get("minute") ?? "00";
  const ss = byType.get("second") ?? "00";
  return createDateTime(date, showSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`);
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

const SAMPLE_DATE_TIME_MINUTE = createDateTime("2026-01-15", "14:30");
const SAMPLE_DATE_TIME_SECOND = createDateTime("2026-01-15", "14:30:45");

export function DateTimePicker({
  locale,
  timeZone,
  hourCycle = "auto",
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
  const currentLocale = useUiLocale(locale);
  const resolvedHourCycle = useMemo(
    () => resolveHourCycle(currentLocale, hourCycle),
    [currentLocale, hourCycle],
  );
  const [entry, setEntry] = useState(() =>
    getInitialEntry(value ?? defaultValue, showSeconds, currentLocale, resolvedHourCycle),
  );
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const [nowSnapshot, setNowSnapshot] = useState<ReturnType<typeof getCurrentDateTime> | null>(
    null,
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const openLabelId = useId();
  const fieldLabelId = props["aria-labelledby"];
  const openLabelledBy = fieldLabelId ? `${openLabelId} ${fieldLabelId}` : undefined;

  if (value !== undefined) {
    const nextEntry = getInitialEntry(value, showSeconds, currentLocale, resolvedHourCycle);
    if (entry.value !== nextEntry.value) {
      setEntry(nextEntry);
    } else if (!editing && entry.value !== "" && entry.text !== nextEntry.text) {
      setEntry(nextEntry);
    }
  }

  const parsed = parseDateTime(entry.value || entry.text, showSeconds);
  const minBound = parseBound(min, showSeconds, "min");
  const maxBound = parseBound(max, showSeconds, "max");
  const fallbackDate = minBound?.date ?? maxBound?.date ?? "1970-01-01";
  const activeDate =
    parsed?.date ??
    (nowSnapshot ? clampDate(nowSnapshot.date, minBound?.date, maxBound?.date) : fallbackDate);
  const bounds = getDayBounds(activeDate, minBound, maxBound);
  const [activeHour, activeMinute, activeSecond] = parsed?.time.split(":") ?? [];
  const placeholder = useMemo(
    () =>
      formatLocalizedDateTime(
        showSeconds ? SAMPLE_DATE_TIME_SECOND : SAMPLE_DATE_TIME_MINUTE,
        currentLocale,
        showSeconds,
        resolvedHourCycle,
      ),
    [currentLocale, showSeconds, resolvedHourCycle],
  );
  const text = { ...dateTimeLabels[uiLanguage(currentLocale)], ...labels };
  const openLabel = props["aria-label"] ? `${text.open} ${props["aria-label"]}` : text.open;
  const invalid = entry.text !== "" && (!parsed || !isWithinBounds(parsed, minBound, maxBound));
  const error = invalid ? text.invalid(placeholder) : "";
  const interactionDisabled = disabled || readOnly;

  useEffect(() => {
    inputRef.current?.setCustomValidity(error);
  }, [error]);

  // Reset discards draft text. A controlled picker still reflects its owner's latest value.
  const resetEntry = useEffectEvent(() => {
    setEntry(getInitialEntry(value ?? defaultValue, showSeconds, currentLocale, resolvedHourCycle));
    setOpen(false);
  });

  useEffect(() => {
    const owner = inputRef.current?.form;
    const reset = () => resetEntry();
    owner?.addEventListener("reset", reset);
    return () => owner?.removeEventListener("reset", reset);
  }, [form]);

  function update(next: Entry) {
    setEntry(next);
    if (next.value !== entry.value) onValueChange?.(next.value);
  }

  function commitText(nextText: string) {
    update({ value: parseDateTime(nextText, showSeconds)?.iso ?? "", text: nextText });
  }

  function commitDateTime(date: string, time: string) {
    const nextDt = createDateTime(date, time);
    update({
      value: nextDt.iso,
      text: formatLocalizedDateTime(nextDt, currentLocale, showSeconds, resolvedHourCycle),
    });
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
    const current = getCurrentDateTime(showSeconds, timeZone);
    if (!isWithinBounds(current, minBound, maxBound)) return;
    commitDateTime(current.date, current.time);
    setOpen(false);
  }

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      setNowSnapshot(getCurrentDateTime(showSeconds, timeZone));
    }
    setOpen(nextOpen);
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <InputGroup className={cn(showSeconds ? "min-w-56" : "min-w-48", className)}>
        <InputGroupInput
          {...props}
          ref={inputRef}
          form={form}
          value={entry.text}
          onBlur={() => {
            setEditing(false);
            if (parsed) {
              const formatted = formatLocalizedDateTime(
                parsed,
                currentLocale,
                showSeconds,
                resolvedHourCycle,
              );
              if (formatted !== entry.text) {
                setEntry({ value: parsed.iso, text: formatted });
              }
            }
          }}
          onFocus={() => setEditing(true)}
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
            className={cn(
              buttonVariants({ variant: "ghost" }),
              inputGroupButtonVariants({ size: "icon-xs" }),
            )}
            data-size="icon-xs"
            aria-label={fieldLabelId ? undefined : openLabel}
            aria-labelledby={openLabelledBy}
            disabled={interactionDisabled}
          >
            {fieldLabelId && (
              <span className="sr-only" id={openLabelId}>
                {text.open}
              </span>
            )}
            <HugeiconsIcon icon={Calendar03Icon} aria-hidden="true" />
          </PopoverTrigger>
        </InputGroupAddon>
        {name && (
          <input type="hidden" name={name} form={form} value={entry.value} disabled={disabled} />
        )}
      </InputGroup>
      <PopoverContent
        aria-labelledby={openLabelledBy}
        align="end"
        className="w-auto gap-0 overflow-hidden p-0"
        initialFocus='[data-slot="calendar-day"][tabindex="0"]'
      >
        {/* SDK 打开后优先按标题命名。已关联字段时，让弹层沿用触发器的完整名称。 */}
        {!fieldLabelId && <PopoverTitle className="sr-only">{openLabel}</PopoverTitle>}
        <div className="flex flex-col sm:flex-row">
          <Calendar
            mode="single"
            locale={currentLocale}
            previousLabel={labels?.previous}
            nextLabel={labels?.next}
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
              "grid divide-x divide-border border-t border-border sm:border-s sm:border-t-0",
              showSeconds ? "grid-cols-3 sm:w-48" : "grid-cols-2 sm:w-36",
            )}
          >
            <TimeColumn
              label={text.hours}
              value={activeHour}
              options={hours}
              formatOption={(hour) => formatHourOption(hour, currentLocale, resolvedHourCycle)}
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
          {timeZone ? (
            <span
              className="truncate font-mono text-[11px] text-muted-foreground"
              data-slot="datetime-timezone"
            >
              {timeZone}
            </span>
          ) : null}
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
  formatOption,
  disabled,
  isDisabled,
  onSelect,
}: {
  label: string;
  value: string | undefined;
  options: string[];
  formatOption?: (option: string) => string;
  disabled?: boolean;
  isDisabled: (option: string) => boolean;
  onSelect: (option: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      <div className="border-b border-border px-2 py-1.5 text-center text-xs font-medium text-muted-foreground select-none">
        {label}
      </div>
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
            className="flex h-7 shrink-0 items-center justify-center rounded-md px-1 text-xs tabular-nums select-none not-aria-selected:hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-foreground aria-selected:bg-primary aria-selected:text-primary-foreground aria-selected:focus-visible:outline-primary-foreground data-disabled:pointer-events-none data-disabled:opacity-35"
          >
            {formatOption ? formatOption(option) : option}
          </ListboxItem>
        ))}
      </ScrollArea>
    </div>
  );
}
