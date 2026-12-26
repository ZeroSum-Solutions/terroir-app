import {
  CLAIM_CONFIDENCES, CLAIM_KINDS, CLAIM_SOURCES, ENTRY_SOURCES, WASTE_REASONS, type Claim, type HistoryEntry, type OwnBottle,
} from "@/domains/pilot/bottles/port";
import { readingTime } from "@/domains/setup/reading-time";

/** A bottle's history in plain words. */
type Said = Extract<HistoryEntry, { kind: "claim" }>["said"];

export const placeWords = ({ path }: OwnBottle["place"]) => path.join(", ");
export const vintageWords = ({ vintageKind, vintageYear }: OwnBottle["wine"]) =>
  (vintageYear !== null ? String(vintageYear) : vintageKind === "non_vintage" ? "NV" : "Vintage unknown");

export function stateWords({ state, capacityMl, gone }: Pick<OwnBottle, "state" | "capacityMl" | "gone">): string {
  const now = state.status === "sealed" ? `Sealed, ${capacityMl} ml` : state.status === "open" ? `Open, ${state.remainingMl} of ${capacityMl} ml left` : `Finished, ${capacityMl} ml`;
  return gone ? `${now}. No longer in your collection.` : now;
}

/** "2019", "May 2019", "May 17, 2019", in the reader's own language. A calendar date has no time zone. */
export function claimDateWords(when: Claim["when"], locale?: string): string {
  if (when === null) return "Date not known";
  const [year, month, day] = when.split("-").map(Number);
  if (month === undefined) return when;
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: day ? "short" : "long", ...(day && { day: "numeric" }), timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, day ?? 1)));
}
/** One date as a title or inside a sentence: "today, 6:42 PM". */
const inside = (at: string) => readingTime(at).replace(/^(Today|Yesterday),/, (word) => word.toLowerCase());

export const saidWords = ({ kind, source, confidence }: Said) => `${CLAIM_KINDS[kind]}. How you know: ${CLAIM_SOURCES[source]}. ${CLAIM_CONFIDENCES[confidence]}.`;

export const SOURCE_WORDS: Record<(typeof ENTRY_SOURCES)[HistoryEntry["kind"]], string> = {
  receipt: "Recorded when it was added", ledger: "Recorded by Terroir", storage: "From your storage map", owner: "What you said",
};

const KEPT: Record<Extract<HistoryEntry, { kind: "open" }>["preservation"], string | null> = {
  none: null, vacuum: "Kept with a vacuum stopper.", argon: "Kept with argon.", coravin: "Kept with Coravin.",
};
const LEFT: Record<string, string> = {
  owner: "You took it out.", unit_changed: "The slots there were changed.", unit_deleted: "That storage was removed from the map.",
  moved: "The bottle was moved.", opened: "The bottle was opened.", finished: "The bottle was finished.", retired: "The bottle left your collection.",
};

/** What a line says: its title, when it was, and the sentences below it. */
export function entryWords(entry: HistoryEntry): { title: string; date: string; details: string[] } {
  const date = readingTime(entry.at);
  switch (entry.kind) {
    case "added": {
      const note = entry.note.trim();
      return { title: "Added to your collection", date, details: [
        ...(entry.count > 1 ? [`${entry.count} bottles were added together.`] : []), `Kept in ${placeWords(entry.place)}.`, ...(note ? [`Your note: ${note}`] : []),
      ] };
    }
    case "open": return { title: "Opened", date, details: [KEPT[entry.preservation]].filter((words) => words !== null) };
    case "pour": case "waste": {
      const reason = entry.kind === "waste" ? Object.entries(WASTE_REASONS).find(([key]) => key === entry.reason)?.[1] ?? entry.reason.trim() : "";
      return { title: entry.kind === "pour" ? `Poured ${entry.amountMl} ml` : `Threw away ${entry.amountMl} ml`, date, details: [
        ...(reason ? [`Reason: ${reason}`] : []), entry.undone ? "This was undone later." : `${entry.remainingMl} ml were left.`,
      ] };
    }
    case "undo": return { title: `Put back ${entry.amountMl} ml`, date, details: [`An earlier line was undone. ${entry.remainingMl} ml were left.`] };
    case "close": return { title: "Finished", date, details: [] };
    case "count": return { title: "Measured what was left", date, details: [`${entry.remainingMl} ml were left.`] };
    case "move": return { title: `Moved to ${placeWords(entry.to)}`, date, details: [`Before: ${placeWords(entry.from)}.`] };
    case "placed": return { title: `Put in ${entry.unitName}`, date, details: [`${entry.slotName}.`] };
    case "left": return { title: `Left ${entry.unitName}`, date, details: [`${entry.slotName}.`, ...(LEFT[entry.reason ?? ""] ? [LEFT[entry.reason ?? ""]] : [])] };
    case "claim": return { title: CLAIM_KINDS[entry.said.kind], date: claimDateWords(entry.said.when), details: [
      ...(entry.said.words?.trim() ? [entry.said.words] : []), `How you know: ${CLAIM_SOURCES[entry.said.source]}. ${CLAIM_CONFIDENCES[entry.said.confidence]}.`,
      `Written down ${inside(entry.at)}.`, ...(entry.takenBackAt === null ? [] : [`You took this back ${inside(entry.takenBackAt)}.`]),
    ] };
  }
}
/** What was said before a correction, on one line. */
export const earlierWords = ({ at, said }: { at: string; said: Said }) =>
  `${claimDateWords(said.when)}: ${saidWords(said)}${said.words?.trim() ? ` ${said.words}` : ""} Written down ${inside(at)}.`;
