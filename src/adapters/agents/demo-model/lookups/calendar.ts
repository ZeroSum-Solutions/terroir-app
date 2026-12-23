/** The days a question names, held to the venue's own calendar. Weeks run Monday to Sunday. */
export type CalendarPeriod = {
  name: "today" | "yesterday" | "the day before yesterday" | "this week" | "last week" | "this month" | "last month" | "this year";
  /** "Since yesterday": up to today as well. */
  since?: true;
};

/** Days to read back, so that the whole period is in the read wherever the venue's midnight falls. */
export const DAYS_TO_READ: Readonly<Record<CalendarPeriod["name"], number>> = {
  today: 2, yesterday: 3, "the day before yesterday": 4, "this week": 8, "last week": 15, "this month": 32, "last month": 63, "this year": 366,
};

const DAY_MS = 86_400_000;
const zoneFor = (timeZone: string) => {
  try { new Intl.DateTimeFormat("en-US", { timeZone }); return timeZone; } catch { return "UTC"; }
};

/** The date at the venue, such as "2026-06-15". Dates compare as text. */
export function venueDate(iso: string, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", { timeZone: zoneFor(timeZone), year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(iso)).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Whether a read from this moment on holds all of that day at the venue, and not only the end of it. */
export const holdsWholeDay = (since: string, day: string, timeZone: string) => venueDate(new Date(Date.parse(since) - 1).toISOString(), timeZone) < day;

const dateOf = (at: number) => new Date(at).toISOString().slice(0, 10);

export type DateRange = { from: string; to: string; /** "last week (Jun 8 to Jun 14, UTC)" */ words: string };

/** The first and last date of the period, both in it, as they were when the records were read. */
export function calendarRange({ name, since }: CalendarPeriod, asOf: string, timeZone: string): DateRange {
  const today = venueDate(asOf, timeZone);
  const [year, month] = today.split("-").map(Number);
  // Whole dates only from here on, so the arithmetic is done in UTC and no clock change reaches it.
  const at = Date.parse(`${today}T00:00:00.000Z`);
  const monday = at - ((new Date(at).getUTCDay() + 6) % 7) * DAY_MS;
  const [first, last] = {
    today: [at, at],
    yesterday: [at - DAY_MS, at - DAY_MS],
    "the day before yesterday": [at - 2 * DAY_MS, at - 2 * DAY_MS],
    "this week": [monday, at],
    "last week": [monday - 7 * DAY_MS, monday - DAY_MS],
    "this month": [Date.UTC(year, month - 1, 1), at],
    "last month": [Date.UTC(year, month - 2, 1), Date.UTC(year, month - 1, 0)],
    "this year": [Date.UTC(year, 0, 1), at],
  }[name];
  const from = dateOf(first), to = since ? today : dateOf(last);
  const show = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", ...(date.startsWith(`${year}-`) ? {} : { year: "numeric" }) }).format(new Date(`${date}T00:00:00.000Z`));
  const zone = zoneFor(timeZone) === "UTC" ? ", UTC" : "";
  return { from, to, words: `${since ? "since " : ""}${name} (${from === to ? show(from) : `${show(from)} to ${show(to)}`}${zone})` };
}
