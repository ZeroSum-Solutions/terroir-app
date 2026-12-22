/**
 * Reading-style timestamps for the screens around service: "Today, 6:42 PM",
 * "Yesterday, 11:05 AM", "Mon 21 Dec, 6:42 PM", "3 Mar 2025, 9:00 AM".
 *
 * Pure: the caller passes `now`, and may pass a locale and a time zone, so a
 * test reads the same on every machine. An unreadable value returns null and
 * the caller decides what to show; a raw ISO string never reaches the screen.
 */
export function formatVenueTime(
  iso: string,
  now: Date = new Date(),
  options: { locale?: string; timeZone?: string } = {},
): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const { locale, timeZone } = options;
  const dayKey = (value: Date) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: "numeric", minute: "2-digit" }).format(at);
  const today = dayKey(now);
  const yesterday = dayKey(new Date(now.getTime() - 86_400_000));
  const day = dayKey(at);
  if (day === today) return `Today, ${time}`;
  if (day === yesterday) return `Yesterday, ${time}`;
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  const date = new Intl.DateTimeFormat(locale, sameYear
    ? { timeZone, weekday: "short", day: "numeric", month: "short" }
    : { timeZone, day: "numeric", month: "short", year: "numeric" }).format(at);
  return `${date}, ${time}`;
}
