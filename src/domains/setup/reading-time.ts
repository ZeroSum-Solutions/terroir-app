/**
 * Making a format takes far longer than using one, and it holds memory outside JavaScript's own. So the times that are
 * written in one go share theirs. After that they are let go, because a device can change its time zone while a page is open.
 */
const shared = new Map<string, Intl.DateTimeFormat>();
function formatFor(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify([locale, options]);
  const found = shared.get(key);
  if (found) return found;
  const made = new Intl.DateTimeFormat(locale, options);
  if (shared.size === 0) queueMicrotask(() => shared.clear());
  shared.set(key, made);
  return made;
}

/**
 * Times as a person at the venue reads them: "Today, 6:42 PM", "Yesterday, 9:05 AM", "Mar 4, 6:42 PM",
 * and the year only when it is not this year. The reader's own clock and time zone are used.
 */
export function readingTime(value: string, now: Date = new Date(), locale?: string, timeZone?: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const time = formatFor(locale, { hour: "numeric", minute: "2-digit", timeZone }).format(date);
  const dayKey = (input: Date) => formatFor("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(input);
  // The day before on the calendar. 24 hours earlier is another day than that around a change of the clock.
  const yesterday = new Date(Date.parse(dayKey(now)) - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (dayKey(date) === dayKey(now)) return `Today, ${time}`;
  if (dayKey(date) === yesterday) return `Yesterday, ${time}`;
  const sameYear = dayKey(date).slice(0, 4) === dayKey(now).slice(0, 4);
  const day = formatFor(locale, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), timeZone }).format(date);
  return `${day}, ${time}`;
}
