import { undoCommand, type BottleCommand, type BottleReceipt, type HistoryEntry, type OwnBottle } from "@/domains/pilot/bottles/port";

import { lineWords, placeWords } from "./history-words";

/** A question about one line of the history. Its command takes nothing out of it. */
export type LineQuestion = {
  entry: HistoryEntry; title: string; description: string; yes: string; no: string; command: BottleCommand;
  /** After a yes, and the line where the reader goes on. */ done: string; goOnAt: (receipt: BottleReceipt) => string; /** When nobody knows if it was done. */ doubt: string;
};

/** What undoes this line, or null when it can't be undone. What the owner said can always be taken back. A bottle that is out is put back while nothing came after, and that doesn't need the right to open and pour. For a pour or waste: a later count of the bottle set its level, so nothing before that can be. `rows` are the lines that were read. While there are more (`isAll` is false), a count can be among those. */
export function undoOf(entry: HistoryEntry, bottle: OwnBottle, rows: readonly HistoryEntry[], isAll: boolean): BottleCommand | null {
  if (entry.kind === "claim") return entry.takenBackAt === null ? { kind: "take_back_claim", bottleId: bottle.bottleId, entryId: entry.entryId } : null;
  if (entry.kind === "take_out") return undoCommand(bottle, entry);
  if (!isAll || !bottle.canService || (entry.kind !== "pour" && entry.kind !== "waste")) return null;
  return rows.some((later) => later.kind === "count" && later.version > entry.version) ? null : undoCommand(bottle, entry);
}
/** The ledger wants to know that it is the same bottle, so the question asks for that. */
export function undoQuestion(entry: HistoryEntry, command: BottleCommand, { place }: Pick<OwnBottle, "place">): LineQuestion {
  if (entry.kind === "take_out") return {
    entry, title: "Put it back?", description: `${lineWords(entry)}. Put it back only if you have this same bottle, still sealed. It goes back to ${placeWords(place)}, but into no slot. The line stays in the history, crossed out.`, yes: "Yes, put it back", no: "Leave it out",
    command, done: "Put back in your collection. Both lines stay in the history.", goOnAt: ({ entryId }) => entryId, doubt: "We don’t know if it was put back. Look at the bottle once the list has loaded.",
  };
  if (entry.kind === "claim") return {
    entry, title: "Take this back?", description: `${lineWords(entry)}. It stays in the history, crossed out, with the date. You can write a new line later.`, yes: "Yes, take it back", no: "Keep it",
    // A taking back is no line of its own.
    command, done: "You took it back. It stays in the history.", goOnAt: () => entry.entryId, doubt: "We don’t know if that was taken back. Look at the line once the list has loaded.",
  };
  return {
    entry, title: "Undo this?", description: `${lineWords(entry)}. Undo it only if you still have this same bottle. To correct it, record it again afterwards. The line stays in the history, crossed out.`, yes: "Yes, undo it", no: "Keep it",
    command, done: "Undone. Both lines stay in the history.", goOnAt: ({ entryId }) => entryId, doubt: "We don’t know if that was undone. Look at the line once the list has loaded.",
  };
}
