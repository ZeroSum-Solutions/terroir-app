/** A wall-clock time with no zone, as a till prints it. */
export type LocalTime = { year: number; month: number; day: number; hour: number; minute: number; second: number };
export type LocalTimeResult =
  | { kind: "exact"; instant: string }
  /** The clocks went forward over this time. */
  | { kind: "missing" }
  /** The clocks went back, so this time happened twice. */
  | { kind: "ambiguous" }
  /** Not a date or time at all, such as 31 April. */
  | { kind: "invalid" };
export type VenueClock = { toUtc(local: LocalTime): LocalTimeResult };

const DAY_MS = 86_400_000;
const asIfUtc = (t: LocalTime) => Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);

/**
 * Converts a venue's wall-clock times to UTC. Null when the time zone is not a named zone this runtime knows:
 * it must name a place, such as "Europe/Berlin". A fixed offset ("+02:00", "EST", "Etc/GMT+5", "SystemV/EST5", "UTC") is refused because
 * it would hide the clock changes. A venue with no zone at all is refused too, never read in this machine's own zone.
 */
export function venueClock(timeZone: string): VenueClock | null {
  if (typeof timeZone !== "string" || !/^(?!(?:etc|systemv)\/)[a-z]+[a-z_]*\//i.test(timeZone)) return null;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
  } catch {
    return null;
  }
  const wallClock = (instant: number) => {
    const part = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
    return asIfUtc({ year: part.year, month: part.month, day: part.day, hour: part.hour, minute: part.minute, second: part.second });
  };
  return {
    toUtc(local) {
      const wall = asIfUtc(local);
      const back = new Date(wall);
      if (!Number.isFinite(wall) || local.year < 2000 || local.year > 2099
        || back.getUTCFullYear() !== local.year || back.getUTCMonth() !== local.month - 1 || back.getUTCDate() !== local.day
        || back.getUTCHours() !== local.hour || back.getUTCMinutes() !== local.minute || back.getUTCSeconds() !== local.second) {
        return { kind: "invalid" };
      }
      // The offsets in force a day either side cover both sides of any clock change; keep those that really give this time.
      const offsets = new Set([wall - DAY_MS, wall + DAY_MS].map((instant) => wallClock(instant) - instant));
      const instants = [...offsets].map((offset) => wall - offset).filter((instant) => wallClock(instant) === wall);
      if (instants.length === 0) return { kind: "missing" };
      if (instants.length > 1) return { kind: "ambiguous" };
      return { kind: "exact", instant: new Date(instants[0]).toISOString().replace(".000Z", "Z") };
    },
  };
}
