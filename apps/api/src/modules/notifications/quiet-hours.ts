const minute = 60_000;

function minutes(time: string) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

export function quietHoursDelay(now: Date, timeZone: string, start: string, end: string) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  });
  const active = (time: string) =>
    start <= end ? time >= start && time < end : time >= start || time < end;
  const local = formatter.format(now);
  if (!active(local)) return 0;

  const minuteStart = Math.floor(now.getTime() / minute) * minute;
  const remaining = (minutes(end) - minutes(local) + 1440) % 1440;
  const target = minuteStart + remaining * minute;
  if (formatter.format(target) === end) return target - now.getTime();

  // 时区偏移在窗口内变化时，结束时间可能不存在或出现两次。沿时间线找第一个非静音分钟。
  let next = minuteStart + minute;
  while (active(formatter.format(next))) next += minute;
  return next - now.getTime();
}
