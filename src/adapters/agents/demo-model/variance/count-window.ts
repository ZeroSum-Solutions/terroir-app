import { namedVenueTime } from "../venue-time";

const MINUTE = "(\\d{4}-\\d{2}-\\d{2}) (\\d{2}:\\d{2}) UTC";
/** What a label adds when a wine was compared between other counts than the report's own, or has a delivery nobody counted yet. */
const SUFFIX = / \((?:(?:counted|no stock at) \d{4}-\d{2}-\d{2} |a later delivery is not counted yet)[^()]*\)$/;
const OWN = new RegExp(`\\((counted|no stock at) ${MINUTE}(?:(?: to|, then counted) ${MINUTE})?`);

/** The wine's own name, without when it was counted: "2026" in that date is no vintage. */
export const nameOf = (label: string) => label.replace(SUFFIX, "");

/** When this wine was counted, at the venue's own time. Null when that is the report's own time. */
export function ownCounts(label: string, timeZone: string): string | null {
  const found = OWN.exec(label);
  if (!found) return null;
  const [, how, day, time, endDay, endTime] = found;
  const at = (date: string, minute: string) => namedVenueTime(`${date}T${minute}:00.000Z`, timeZone);
  if (endDay === undefined) return `counted ${at(day, time)}`;
  return how === "counted" ? `from ${at(day, time)} to ${at(endDay, endTime)}` : `with none in stock at ${at(day, time)}, then counted ${at(endDay, endTime)}`;
}
