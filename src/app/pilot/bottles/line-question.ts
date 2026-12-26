import { undoCommand, type BottleCommand, type BottleReceipt, type HistoryEntry, type OwnBottle } from "@/domains/pilot/bottles/port";

import type { ClaimEntry } from "./claim-form";
import { lineWords, placeWords } from "./history-words";

/** A question about one line of the history. Its command takes nothing out of it. */
export type LineQuestion = {
  entry: HistoryEntry; title: string; description: string; yes: string; no: string; command: BottleCommand;
  /** After a yes, and the line where the reader goes on. */ done: string; goOnAt: (receipt: BottleReceipt) => string; /** When nobody knows if it was done. */ doubt: string;
};

export function takeBackQuestion(entry: ClaimEntry, bottleId: string): LineQuestion {
  return {
    entry, title: "Take this back?", description: `${lineWords(entry)}. It stays in the history, crossed out, with the date. You can write a new line later.`, yes: "Take it back", no: "Keep it",
    command: { kind: "take_back_claim", bottleId, entryId: entry.entryId }, done: "You took it back. It stays in the history.", goOnAt: () => entry.entryId,
    doubt: "We don’t know if that was taken back. Look at the line once the list has loaded.",
  };
}

/** What undoes this line, or null when it can't be undone. The right to open and pour isn't needed to put a bottle back. */
export const undoOf = (entry: HistoryEntry, bottle: OwnBottle): BottleCommand | null => (bottle.canService || entry.kind === "take_out" ? undoCommand(bottle, entry) : null);
/** The ledger wants to know that it is the same bottle, so the question asks for that. */
export function undoQuestion(entry: HistoryEntry, command: BottleCommand, { place }: Pick<OwnBottle, "place">): LineQuestion {
  if (entry.kind === "take_out") return {
    entry, title: "Put it back?", description: `${lineWords(entry)}. Put it back only if you have this same bottle, still sealed. It goes back to ${placeWords(place)}, but into no slot. The line stays in the history, crossed out.`, yes: "Yes, put it back", no: "Leave it out",
    command, done: "Put back in your collection. Both lines stay in the history.", goOnAt: ({ entryId }) => entryId, doubt: "We don’t know if it was put back. Look at the bottle once the list has loaded.",
  };
  return {
    entry, title: "Undo this?", description: `${lineWords(entry)}. Undo it only if you still have this same bottle. To correct it, record it again afterwards. The line stays in the history, crossed out.`, yes: "Yes, undo it", no: "Keep it",
    command, done: "Undone. Both lines stay in the history.", goOnAt: ({ entryId }) => entryId, doubt: "We don’t know if that was undone. Look at the line once the list has loaded.",
  };
}
