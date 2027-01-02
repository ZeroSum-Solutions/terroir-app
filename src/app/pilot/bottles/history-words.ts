import {
  CLAIM_CONFIDENCES, CLAIM_KINDS, CLAIM_SOURCES, ENTRY_SOURCES, OUT_REASONS, WASTE_REASONS, type BottleVintage, type Claim, type HistoryEntry, type OwnBottle,
} from "@/domains/pilot/bottles/port";
import { readingTime } from "@/domains/setup/reading-time";

/** A bottle's history in plain words. */
type Said = Extract<HistoryEntry, { kind: "claim" }>["said"];

export const placeWords = ({ path }: OwnBottle["place"]) => path.join(", ");
export const vintageWords = ({ vintageKind, vintageYear }: BottleVintage) =>
  (vintageYear !== null ? String(vintageYear) : vintageKind === "non_vintage" ? "NV" : "Vintage unknown");

export function stateWords({ state, capacityMl, gone }: Pick<OwnBottle, "state" | "capacityMl" | "gone">): string {
  const now = state.status === "sealed" ? `Sealed, ${capacityMl} ml` : state.status === "open" ? `Open, ${state.remainingMl} of ${capacityMl} ml left` : `Finished, ${capacityMl} ml`;
  return gone ? `${now}. No longer in your collection.` : now;
}

/** "2019", "May 2019", "May 17, 2019", in the reader's own language, and in the calendar that the owner was asked for. A calendar date has no time zone. */
export function claimDateWords(when: Claim["when"], locale?: string): string {
  if (when === null) return "Date not known";
  const [year, month, day] = when.split("-").map(Number);
  if (month === undefined) return when;
  return new Intl.DateTimeFormat(locale, { calendar: "gregory", year: "numeric", month: day ? "short" : "long", ...(day && { day: "numeric" }), timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, day ?? 1)));
}
/** In the same calendar as the owner's dates, so one line never counts the years in two ways. A device that already does keeps its own date and clock. */
function timeWords(at: string): string {
  const { locale, calendar } = new Intl.DateTimeFormat().resolvedOptions();
  return readingTime(at, new Date(), calendar === "gregory" ? undefined : new Intl.Locale(locale, { calendar: "gregory" }).toString());
}
/** A time inside a sentence, which brings its own full stop: "today, 6:42 PM". */
const inside = (at: string) => timeWords(at).replace(/^(Today|Yesterday),/, (word) => word.toLowerCase()).replace(/\.$/, "");
const leftWords = (ml: number) => `${ml} ml ${ml === 1 ? "was" : "were"} left.`;
/** With the two questions of the form, so "Not sure" is never read as doubt about the source. */
const knownWords = ({ source, confidence }: Said) => `How you know: ${CLAIM_SOURCES[source]}. How sure you are: ${CLAIM_CONFIDENCES[confidence]}.`;

export const correctedWords = ({ vintageKind, vintageYear }: BottleVintage) => (vintageKind === "unknown" ? "not known" : vintageKind === "non_vintage" ? "no vintage" : String(vintageYear));
/** The words for a reason, or the ones that the ledger holds when they are none of ours. */
export const reasonWords = (reasons: Readonly<Record<string, string>>, reason: string) => (Object.hasOwn(reasons, reason) ? reasons[reason] : reason.trim());

export const SOURCE_WORDS: Record<(typeof ENTRY_SOURCES)[HistoryEntry["kind"]], string> = {
  receipt: "Recorded when it was added", ledger: "Recorded by Terroir", storage: "From your storage map", owner: "What you said",
};

const KEPT: Record<Extract<HistoryEntry, { kind: "open" }>["preservation"], string | null> = {
  none: null, vacuum: "Kept with a vacuum stopper.", argon: "Kept with argon.", coravin: "Kept with Coravin.",
};
/** Why a bottle left its slot, in Storage's words and in ours. */
export const LEFT: Record<Extract<HistoryEntry, { kind: "left" }>["reason"], string> = {
  owner: "You moved it or took it out.", unit_changed: "The slots there were changed.", unit_deleted: "That storage was removed from the map.",
  moved: "The bottle was moved.", opened: "The bottle was opened.", finished: "The bottle was finished.", retired: "The bottle left your collection.",
};

/** What a line says: its title, when it was, and the sentences below it. */
export function entryWords(entry: HistoryEntry): { title: string; date: string; details: string[] } {
  const date = timeWords(entry.at);
  switch (entry.kind) {
    case "added": {
      const note = entry.note.trim();
      return { title: "Added to your collection", date, details: [
        ...(entry.count > 1 ? [`${entry.count} bottles were added together.`] : []), `Kept in ${placeWords(entry.place)}.`, ...(note ? [`Your note: ${note}`] : []),
      ] };
    }
    case "open": return { title: "Opened", date, details: [KEPT[entry.preservation]].filter((words) => words !== null) };
    case "pour": case "waste": {
      const reason = entry.kind === "waste" ? reasonWords(WASTE_REASONS, entry.reason) : "";
      return { title: entry.kind === "pour" ? `Poured ${entry.amountMl} ml` : `Threw away ${entry.amountMl} ml`, date, details: [
        ...(reason ? [`Reason: ${reason}`] : []), entry.undone ? "This was undone later." : leftWords(entry.remainingMl),
      ] };
    }
    case "undo": return { title: `Put back ${entry.amountMl} ml`, date, details: [`An earlier line was undone. ${leftWords(entry.remainingMl)}`] };
    case "close": return { title: "Finished", date, details: [] };
    case "count": return { title: "Measured what was left", date, details: [leftWords(entry.remainingMl)] };
    case "move": return { title: `Moved to ${placeWords(entry.to)}`, date, details: [`Before: ${placeWords(entry.from)}.`] };
    case "take_out": {
      const [reason, note] = [reasonWords(OUT_REASONS, entry.reason), entry.note?.trim()];
      return { title: "Taken out of your collection", date, details: [
        ...(reason ? [`Reason: ${reason}`] : []), ...(note ? [`Your note: ${note}`] : []), ...(entry.undone ? ["This was undone later."] : []),
      ] };
    }
    case "put_back": return { title: "Put back in your collection", date, details: ["An earlier line was undone."] };
    case "year": return { title: `Vintage corrected: ${correctedWords(entry.after)}`, date, details: [`Before: ${correctedWords(entry.before)}. This goes for every bottle that you added as this wine.`] };
    case "placed": return { title: `Put in ${entry.unitName}`, date, details: [`${entry.slotName}.`] };
    case "left": return { title: `Left ${entry.unitName}`, date, details: [`${entry.slotName}.`, LEFT[entry.reason]] };
    case "claim": return { title: CLAIM_KINDS[entry.said.kind], date: claimDateWords(entry.said.when), details: [
      ...(entry.said.words?.trim() ? [entry.said.words] : []), knownWords(entry.said),
      `Written down ${inside(entry.at)}.`, ...(entry.takenBackAt === null ? [] : [`You took this back ${inside(entry.takenBackAt)}.`]),
    ] };
  }
}
/** What the owner said happened, inside a sentence, which brings its own full stop: "Bought, May 2019". */
const saidWords = ({ kind, when }: Said) => `${CLAIM_KINDS[kind]}, ${when === null ? "date not known" : claimDateWords(when).replace(/\.$/, "")}`;
/**
 * The rows as they are by the newest page. A later page can hold the words that replaced earlier ones, which are left out then,
 * or an undo that was made after the page with its line was read.
 */
export function newestLines(rows: readonly HistoryEntry[]): HistoryEntry[] {
  const replaced = new Set(rows.flatMap((entry) => (entry.kind === "claim" ? entry.earlier.map(({ entryId }) => entryId) : [])));
  const undone = new Set(rows.flatMap((entry) => (entry.kind === "undo" || entry.kind === "put_back" ? [entry.undoes] : [])));
  return rows.filter(({ entryId }) => !replaced.has(entryId))
    .map((entry) => ("undone" in entry && !entry.undone && undone.has(entry.entryId) ? { ...entry, undone: true } : entry));
}
/** A line inside a sentence: "Poured 150 ml, today, 6:42 PM". */
export const lineWords = (entry: HistoryEntry) => (entry.kind === "claim" ? saidWords(entry.said) : `${entryWords(entry).title}, ${inside(entry.at)}`);
/** What was said before a correction. The owner's words stand on a line of their own, apart from what Terroir adds. */
export const earlierWords = ({ at, said }: { at: string; said: Said }) =>
  `${saidWords(said)}. ${knownWords(said)} Written down ${inside(at)}.${said.words?.trim() ? `\n${said.words}` : ""}`;
