/** The last value a datetime-local field accepts. Without it a browser lets a fifth year digit in and empties the field. */
export const LOCAL_INPUT_MAX = "9999-12-31T23:59";

/** A local time with no offset. One that isn't settled also names the time zone it was typed in: 2026-11-01T01:30[Europe/London]. */
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(\[([^\]]+)\])?$/;
const ZONE = /\[[^\]]*\]$/;
const DAY_MS = 86_400_000;

const zoneHere = () => Intl.DateTimeFormat().resolvedOptions().timeZone ?? "unknown";
/** An unsettled time typed in another time zone. Here it may be some other moment, so it can't be read. */
const moved = (value: string) => { const zone = LOCAL.exec(value)?.[4]; return !!zone && zone !== zoneHere(); };

/** A written time as a moment, or NaN. A day the calendar doesn't have (30 February) is not moved to one it has. */
export function readInstant(value: string): number {
  const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  // The calendar repeats every 400 years, and Date.UTC misreads years below 100.
  if (day && Number(day[3]) > new Date(Date.UTC(2000 + Number(day[1]) % 400, Number(day[2]), 0)).getUTCDate()) return Number.NaN;
  return value && !moved(value) ? Date.parse(value.replace(ZONE, "")) : Number.NaN;
}

/** A saved ISO time as the value a datetime-local field shows, in this browser's time zone. */
export function toLocalInput(iso: string) {
  const t = readInstant(iso);
  if (Number.isNaN(t)) return "";
  const d = new Date(t);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  // A four-digit year keeps the field filled while someone is still typing it (0002, 0020, 0202).
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The field's local time as an ISO time with an offset, which the server requires. */
export function fromLocalInput(value: string) {
  const t = readInstant(value);
  return Number.isNaN(t) ? "" : new Date(t).toISOString();
}

/** When clocks go back, one hour happens twice. Both moments that read the same as this one, or null at any other time. */
export function repeatedHour(value: string): { before: string; after: string } | null {
  const t = readInstant(value);
  if (Number.isNaN(t)) return null;
  const gap = (new Date(t + DAY_MS).getTimezoneOffset() - new Date(t - DAY_MS).getTimezoneOffset()) * 60_000;
  if (gap <= 0) return null;
  const shown = toLocalInput(value), iso = (at: number) => new Date(at).toISOString();
  if (toLocalInput(iso(t + gap)) === shown) return { before: iso(t), after: iso(t + gap) };
  if (toLocalInput(iso(t - gap)) === shown) return { before: iso(t - gap), after: iso(t) };
  return null;
}

/**
 * What a local time with no offset leaves open: "skipped" when clocks went forward past it, so it never
 * happened, "repeated" when it happened twice and nobody has said which, or "moved" when it was left open in
 * another time zone. Null when it is one moment.
 */
export function localTimeProblem(value: string): "skipped" | "repeated" | "moved" | null {
  if (moved(value)) return "moved";
  if (!LOCAL.test(value) || Number.isNaN(readInstant(value))) return null;
  if (toLocalInput(value) !== value.slice(0, 16)) return "skipped";
  return repeatedHour(value) ? "repeated" : null;
}

/**
 * Like `fromLocalInput`, but never picks a moment for the person: a skipped or repeated local time is kept as
 * typed, with its time zone, until it is settled. Editing the minutes inside a repeated hour keeps the side chosen in `previous`.
 */
export function readLocalInput(value: string, previous = ""): string {
  const problem = localTimeProblem(value);
  if (!problem) return fromLocalInput(value);
  const settled = problem === "repeated" && !LOCAL.test(previous) && toLocalInput(previous).slice(0, 10) === value.slice(0, 10);
  const chosen = settled ? repeatedHour(previous) : null, hour = repeatedHour(value);
  if (!chosen || !hour) return `${value.replace(ZONE, "")}[${zoneHere()}]`;
  return readInstant(previous) === readInstant(chosen.after) ? hour.after : hour.before;
}

/** What a datetime-local field shows for a saved time, or for a local time that is not settled yet. Empty for one from another time zone, so it is chosen again. */
export function shownLocalInput(value: string) {
  const problem = localTimeProblem(value);
  return problem && problem !== "moved" ? value.slice(0, 16) : toLocalInput(value);
}
