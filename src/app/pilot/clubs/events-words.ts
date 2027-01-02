import type { EventCard, EventTime, Seat } from "@/domains/pilot/clubs/port";
import type { NamedWine } from "@/domains/pilot/wines/port";

/** Tastings in plain words, and where their page is. */

export const EVENT_PAGE = "/pilot/clubs/event";
export const eventHref = (eventId: string, show?: "edit" | "wines") => `${EVENT_PAGE}?id=${eventId}${show ? `&show=${show}` : ""}`;
/** The form for a new one. */
export const planHref = (clubId: string) => `${EVENT_PAGE}?club=${clubId}`;
export const wineHref = ({ wineId, editionId }: Pick<NamedWine, "wineId" | "editionId">) => `/pilot/wines?${new URLSearchParams({ id: wineId, ...(editionId ? { edition: editionId } : {}) })}`;

/** The clock on the wall at the tasting, as it stands: nobody has to convert it, wherever they read it. */
const wall = (local: string, style: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { ...style, timeZone: "UTC" }).format(Date.parse(`${local}:00Z`)).replaceAll("\u202f", " ");
const CLOCK = { hour: "numeric", minute: "2-digit" } as const;
export const dayWords = (local: string) => wall(local, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
/** "Lisbon time" for Europe/Lisbon. */
export const zoneWords = (timeZone: string) => (timeZone.includes("/") ? `${timeZone.split("/").at(-1)!.replaceAll("_", " ")} time` : timeZone);
/** "7:00 PM to 9:00 PM, Lisbon time". It names the day of the end when that is another one. */
export function hoursWords({ startsLocal, endsLocal, timeZone }: EventTime): string {
  const isOneDay = startsLocal.slice(0, 10) === endsLocal.slice(0, 10), day = isOneDay ? "" : ` on ${wall(endsLocal, { weekday: "long", month: "long", day: "numeric" })}`;
  return `${wall(startsLocal, CLOCK)} to ${wall(endsLocal, CLOCK)}${day}, ${zoneWords(timeZone)}`;
}

/** "1 hour 30 minutes". */
export function lengthWords(minutes: number): string {
  const count = (n: number, one: string) => (n === 0 ? null : `${n} ${one}${n === 1 ? "" : "s"}`);
  return [count(Math.floor(minutes / 60), "hour"), count(minutes % 60, "minute")].filter(Boolean).join(" ");
}

/** Where somebody stands. A seat can't be had any more once it has started. */
export function seatWords(seat: Seat, { time }: Pick<EventCard, "time">, now: number): string {
  if (seat === "none") return "You have no seat";
  if (seat === "going") return isOver({ time }, now) ? "You had a seat" : "You have a seat";
  return isStarted({ time }, now) ? "You didn’t get a seat" : "You’re waiting for a seat";
}
/** Once it is over nobody waits, and who came isn't known: only who had a seat. */
export function seatsWords({ seats, going, waiting }: Pick<EventCard, "seats" | "going" | "waiting">, isOver = false): string {
  const count = (n: number) => n.toLocaleString("en-US");
  if (isOver) return going === 1 ? "1 person had a seat" : `${count(going)} people had a seat`;
  const taken = seats === null ? (going === 1 ? "1 person is coming" : `${count(going)} people are coming`) : `${count(going)} of ${seats === 1 ? "1 seat" : `${count(seats)} seats`} taken`;
  return waiting === 0 ? taken : `${taken}, ${count(waiting)} waiting`;
}

/** "Cancelled · Sun, Dec 27, 2026 · 7:00 PM · Ribeira". The zone stands on the page itself. */
export const aboutEvent = ({ state, time: { startsLocal }, area }: Pick<EventCard, "state" | "time" | "area">) =>
  [state === "cancelled" ? "Cancelled" : null, wall(startsLocal, { weekday: "short", year: "numeric", month: "short", day: "numeric" }), wall(startsLocal, CLOCK), area].filter(Boolean).join(" · ");

export const isStarted = ({ time }: Pick<EventCard, "time">, now: number) => Date.parse(time.startsAt) <= now;
export const isOver = ({ time }: Pick<EventCard, "time">, now: number) => Date.parse(time.endsAt) <= now;
/** What the clock says of a tasting. Nobody can do less or more because of it: that is for the server to say. */
export function stageWords({ state, time }: Pick<EventCard, "state" | "time">, now: number): string | null {
  if (state === "cancelled") return "This tasting is cancelled.";
  return isOver({ time }, now) ? "This tasting is over." : isStarted({ time }, now) ? "This tasting has started." : null;
}
