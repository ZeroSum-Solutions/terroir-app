/** Wall-clock times at a venue, as the database reads them (venue_instant, as 0184 leaves it), with the hour that happens twice. */
const DAY = 86_400_000;

function wallClock(moment: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(moment));
  const part = (type: string) => Number(parts.find((item) => item.type === type)!.value);
  return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
}

/**
 * Every moment at which the venue's clocks show `local` ("2026-10-25T02:30"), earliest first: none for a day that
 * does not exist or an hour the clocks skip, two for an hour that happens twice. Null for an unknown time zone.
 */
export function venueInstants(local: string, timeZone: string): Date[] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!match) return [];
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  if (new Date(wall).toISOString().slice(0, 16) !== local) return [];
  try {
    // The offsets in use a day before and a day after are the only two that can apply around one change of the clocks.
    const offsets = new Set([-DAY, 0, DAY].map((step) => wallClock(wall + step, timeZone) - (wall + step)));
    return [...new Set([...offsets].map((offset) => wall - offset))].filter((moment) => wallClock(moment, timeZone) === wall)
      .sort((left, right) => left - right).map((moment) => new Date(moment));
  } catch {
    return null;
  }
}
