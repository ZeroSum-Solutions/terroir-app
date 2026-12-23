/** Plain words shared by the Service and Count screens. One term per thing: bottle, open bottle, place, count, pour. */

import type { BottleCommand } from "./write-off/entry-state";

const DAY_MS = 86_400_000;

function startOfDay(value: Date): number {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
}

/** "Today, 6:42 PM", "Yesterday, 9:10 AM" or "Mon 21 Dec, 6:42 PM" in the reader's own locale and time zone. */
export function readableTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "time unknown";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "time unknown";
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  const date = at.toLocaleDateString(undefined, {
    weekday: "short", day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
  return `${date}, ${time}`;
}

export function bottleStatusWord(status: string): string {
  return status === "open" ? "Open" : status === "sealed" ? "Sealed" : status === "closed" ? "Finished" : status;
}

export function vintageWord(identity: { vintageKind?: string; vintageYear?: number | null }): string {
  return identity.vintageKind === "non_vintage" ? "NV" : identity.vintageYear ? String(identity.vintageYear) : "Vintage unknown";
}

/** Last characters of an ID, for telling two otherwise identical bottles apart. */
export function shortRef(id: string): string {
  return id.slice(-6);
}

/** Names each ID in one list by its last characters: six, or as many as it takes for no two to read the same. */
export function refsFor(ids: Iterable<string>): (id: string) => string {
  const all = [...new Set(ids)], longest = Math.max(6, ...all.map(id => id.length));
  let size = 6;
  while (size < longest && new Set(all.map(id => id.slice(-size))).size < all.length) size++;
  return id => id.slice(-size);
}

/** "2 bottles more than expected", "1 bottle fewer than expected", "40 ml less than expected", "As expected". */
export function differenceWords(observed: number, expected: number, unit: "ml" | "bottle"): string {
  const diff = observed - expected;
  if (diff === 0) return "As expected";
  const size = Math.abs(diff);
  if (unit === "ml") return `${size} ml ${diff > 0 ? "more" : "less"} than expected`;
  return `${plural(size, "bottle")} ${diff > 0 ? "more" : "fewer"} than expected`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** What a confirmed entry did, for the card that reports it: "150 ml poured from Rosé". */
export function entrySummary(command: BottleCommand, wineName: string): string {
  switch (command.kind) {
    case "pour": return `${command.amountMl} ml poured from ${wineName}`;
    case "waste": return `${command.amountMl} ml of ${wineName} wasted`;
    case "undo": return `${command.restoreMl} ml put back in ${wineName}`;
    case "open": return `${wineName} opened`;
    case "close": return `${wineName} closed`;
    case "write_off": return `${wineName} written off`;
    case "sell_bottle": return `Whole bottle of ${wineName} sold`;
  }
}

/** The same time inside a sentence: "today, 6:42 PM". */
export function timeInSentence(iso: string | null | undefined, now: Date = new Date()): string {
  return readableTime(iso, now).replace(/^(Today|Yesterday),/, word => word.toLowerCase());
}

/** To the second, for telling apart two entries made in the same minute: "Mon 21 Dec, 6:42:07 PM". */
export function exactTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit" });
}
