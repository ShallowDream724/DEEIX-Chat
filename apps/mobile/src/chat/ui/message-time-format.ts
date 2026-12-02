const beijingOffset = 8 * 60 * 60 * 1000;
const day = 24 * 60 * 60 * 1000;
const weekdays = "日一二三四五六";
const pad = (value: number) => String(value).padStart(2, "0");

export function beijingDay(now: number) {
  return Math.floor((now + beijingOffset) / day);
}

export function nextBeijingMidnight(now: number) {
  return (beijingDay(now) + 1) * day - beijingOffset;
}

/** The server supplies RFC 3339 instants. Use UTC accessors for Beijing's fixed +08:00 civil clock. */
export function messageTimestamp(createdAt: string, today: number) {
  const instant = Date.parse(createdAt);
  if (!Number.isFinite(instant)) return;
  const date = new Date(instant + beijingOffset);
  const year = date.getUTCFullYear(), month = date.getUTCMonth() + 1, d = date.getUTCDate();
  const clock = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  const age = today - beijingDay(instant);
  const currentYear = new Date(today * day).getUTCFullYear();
  let prefix = "";
  if (age === 1) prefix = "昨天 ";
  else if (age !== 0) prefix = (year === currentYear ? "" : year + ".") + month + "." + d + " ";
  return { short: prefix + clock, full: `${year}年${month}月${d}日星期${weekdays[date.getUTCDay()]} ${clock}:${pad(date.getUTCSeconds())}` };
}
