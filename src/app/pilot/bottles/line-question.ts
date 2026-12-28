import { undoCommand, type BottleCommand, type BottleReceipt, type HistoryEntry, type OwnBottle } from "@/domains/pilot/bottles/port";

import { lineWords } from "./history-words";

/** A question about one line of the history. Its command takes nothing out of it. */
export type LineQuestion = {
  entry: HistoryEntry; title: string; description: string; yes: string; no: string; command: BottleCommand;
  /** After a yes, and the line where the reader goes on. */ done: string; goOnAt: (receipt: BottleReceipt) => string; /** When nobody knows if it was done. */ doubt: string;
};

/** What undoes this pour or waste, or null when it can't be undone. A later count of the bottle set its level, so nothing before that can be. `rows` are the lines that were read. While there are more (`isAll` is false), a count can be among those. */
export function undoOf(entry: HistoryEntry, bottle: OwnBottle, rows: readonly HistoryEntry[], isAll: boolean): BottleCommand | null {
  if (!isAll || !bottle.canService || (entry.kind !== "pour" && entry.kind !== "waste")) return null;
  return rows.some((later) => later.kind === "count" && later.version > entry.version) ? null : undoCommand(bottle, entry);
}
/** The ledger wants to know that it is the same bottle, so the question asks for that. */
export function undoQuestion(entry: HistoryEntry, command: BottleCommand): LineQuestion {
  return {
    entry, title: "Undo this?", description: `${lineWords(entry)}. Undo it only if you still have this same bottle. To correct it, record it again afterwards. The line stays in the history, crossed out.`, yes: "Yes, undo it", no: "Keep it",
    command, done: "Undone. Both lines stay in the history.", goOnAt: ({ entryId }) => entryId, doubt: "We don’t know if that was undone. Look at the line once the list has loaded.",
  };
}
